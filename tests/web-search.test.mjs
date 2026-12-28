import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {prepareSearch,runSearch} from '../server/web-search.mjs'

function setEndpoint(t,url){
  const saved=process.env.AI_OFFICE_SEARXNG
  if(url===null)delete process.env.AI_OFFICE_SEARXNG
  else process.env.AI_OFFICE_SEARXNG=url
  t.after(()=>{
    if(saved===undefined)delete process.env.AI_OFFICE_SEARXNG
    else process.env.AI_OFFICE_SEARXNG=saved
  })
}
async function local(t,handler){
  const server=createServer(handler)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port
  t.after(()=>{
    server.close()
    server.closeAllConnections()
  })
  setEndpoint(t,url+'/test/')
}
function intercept(t,fn){
  const original=globalThis.fetch
  globalThis.fetch=fn
  t.after(()=>{globalThis.fetch=original})
}
const spec=(query,source='wiki')=>({tool:'web',source,query})
const run=(query,source,signal)=>runSearch({spec:spec(query,source),signal})
const items=text=>JSON.parse(text.split('\n')[1])

test('只接受单行公开检索词，拒绝隐形字符、密钥、自定义请求参数和来源地址',t=>{
  assert.deepEqual(prepareSearch({tool:'web',query:' 中文 资料  '}),spec('中文 资料'))
  for(const obj of [null,{},spec(''),spec('词\n语'),spec('有\u202e词'),spec('sk-'+'a'.repeat(28)),
    spec('x'.repeat(241)),spec('x','toString'),spec('x','https://example.com'),{...spec('x'),url:'https://example.com'}])
    assert.throws(()=>prepareSearch(obj))
  setEndpoint(t,null)
  const search=()=>prepareSearch(spec('示例','searxng'))
  assert.throws(search,/尚未配置/)
  for(const value of ['file:///bad','http://example.com','http://127.0.0.1.example.com','https://example.net/?key=abcd','https://alice:a@example.org','https://example.org/#anchor']){
    process.env.AI_OFFICE_SEARXNG=value
    assert.throws(search)
  }
  process.env.AI_OFFICE_SEARXNG='https://example.org/search'
  assert.deepEqual(search(),spec('示例','searxng'))
})

test('Wikipedia 按语言选域名并保留条目链接，GitHub 仅返回来源库和说明，均不传凭据',async t=>{
  const sent=[]
  intercept(t,async(url,options)=>{
    sent.push(url)
    assert.equal(options.method,'GET')
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'manual')
    assert.deepEqual(Object.keys(options.headers).sort(),['Accept','User-Agent'])
    assert.ok(!options.body)
    const data=url.hostname==='api.github.com'
      ?{items:[{full_name:'demo/project',html_url:'https://github.com/demo/project',description:'项目'},
        {full_name:'外部页面',html_url:'https://example.com'}]}
      :{query:{search:[{pageid:123,title:'知识',snippet:'<span>摘录</span> &amp; 说明<script>不显示</script>'}]}}
    return new Response(JSON.stringify(data))
  })
  const title='你好 &lang=other'
  const cn=items(await run(title))
  assert.equal(sent[0].searchParams.get('srsearch'),title)
  assert.equal(sent[0].searchParams.has('lang'),false)
  assert.deepEqual(cn,[{title:'知识',url:'https://zh.wikipedia.org/?curid=123',summary:'摘录 & 说明'}])
  assert.equal(items(await run('Python'))[0].url,'https://en.wikipedia.org/?curid=123')
  const repos=items(await run('test + sample','github'))
  assert.equal(sent[2].origin+sent[2].pathname,'https://api.github.com/search/repositories')
  assert.equal(sent[2].searchParams.get('q'),'test + sample')
  assert.deepEqual(repos,[{title:'demo/project',url:'https://github.com/demo/project',summary:'项目'}])
})

test('回环 SearXNG 实际 HTTP 请求，限制地址、重复项、条数和长度，不跟随结果页',async t=>{
  const seen=[]
  await local(t,(req,res)=>{
    seen.push({path:req.url,headers:req.headers})
    const results=[{url:'javascript:alert(1)'},{url:'http://example.org/insecure'},
      {url:'https://user:secret@example.org/'},{url:'https://example.org/doc',title:'文档',content:'摘要'},
      {url:'https://example.org/doc',title:'重复文档'}]
    for(let i=0;i<9;i++)results.push({url:'https://example.org/item/'+i,title:'示例',content:'长'.repeat(1000)})
    res.end(JSON.stringify({results}))
  })
  const reply=await run('实例 + tool','searxng')
  assert.equal(seen.length,1)
  assert.equal(seen[0].path,'/test/search?q=%E5%AE%9E%E4%BE%8B+%2B+tool&format=json')
  assert.equal(seen[0].headers.authorization,undefined)
  assert.equal(seen[0].headers.cookie,undefined)
  assert.ok(reply.length<6000)
  assert.doesNotMatch(reply,/secret|重复|insecure|127\.0\.0\.1/)
  assert.equal(items(reply).length,5)
  assert.equal(items(reply)[0].url,'https://example.org/doc')
})

test('重定向、超量响应、无效 JSON 和限流都给出明确失败',async t=>{
  const requests=[]
  await local(t,(req,res)=>{
    const q=new URL(req.url,'https://example.org').searchParams.get('q')
    requests.push(q)
    if(q==='redirect')res.writeHead(302,{location:'/never'})
    if(q==='limit')res.writeHead(429)
    if(q==='large'){
      res.writeHead(200,{'Transfer-Encoding':'chunked'})
      res.write('x'.repeat(512*1024))
    }
    res.end('x')
  })
  for(const [q,message] of [['redirect',/重定向/],['limit',/限流/],['large',/512 KiB/],['invalid',/JSON/]])
    await assert.rejects(()=>run(q,'searxng'),message)
  assert.deepEqual(requests,['redirect','limit','large','invalid'])
})

test('启动前取消不会发请求，收到首段后可中止读取，请求超时会主动断开',async t=>{
  const started=Promise.withResolvers()
  let count=0
  await local(t,(_,res)=>{
    count++
    res.write('{"results":[')
    started.resolve()
  })
  await assert.rejects(()=>run('skip','searxng',AbortSignal.abort()),{name:'AbortError'})
  assert.equal(count,0)
  const controller=new AbortController()
  const pending=run('cancel','searxng',controller.signal)
  await started.promise
  controller.abort()
  await assert.rejects(pending,{name:'AbortError'})
  assert.equal(count,1)
  const timeout=AbortSignal.timeout
  t.after(()=>{AbortSignal.timeout=timeout})
  AbortSignal.timeout=ms=>{
    assert.equal(ms,12000)
    return timeout(60)
  }
  await assert.rejects(()=>run('slow','searxng'),/12 秒/)
})
