import test from 'node:test'
import assert from 'node:assert/strict'
import {lineDiff,diffPage} from '../src/lineDiff.ts'

function check(before,after){
  const d=lineDiff(before,after)
  const old=[],next=[]
  let from=0,to=0,added=0,removed=0
  for(const s of d.spans){
    assert.ok(s.length>0)
    assert.equal(s.from,from)
    assert.equal(s.to,to)
    const a=d.oldLines.slice(from,from+s.length)
    const b=d.newLines.slice(to,to+s.length)
    if(s.kind==='equal')assert.deepEqual(a,b)
    if(s.kind==='insert')added+=s.length
    else{old.push(a.join(''));from+=s.length}
    if(s.kind==='delete')removed+=s.length
    else{next.push(b.join(''));to+=s.length}
  }
  assert.equal(old.join(''),before??'')
  assert.equal(next.join(''),after)
  assert.equal(d.added,added)
  assert.equal(d.removed,removed)
  return d
}

test('新建、移除、空文本、BOM、CRLF 和结尾换行都能从差异还原',()=>{
  for(const text of ['', '\n\n', '首行\n末行', 'a\r\nb\rc\n', '\ufeff你好 👋\n']){
    const created=check(null,text)
    assert.equal(created.added,created.newLines.length)
    assert.equal(created.removed,0)
    assert.equal(check(text,'').removed,created.added)
    assert.equal(check(text,text).added,0)
  }
  const d=check('aaa\r\nbbb\n','aaa\nbbb')
  assert.equal(d.removed,2)
  assert.equal(d.added,2)
  assert.equal(check(null,'\n\n').added,2)
})

test('保留中间未改动的行，标记新旧文件的对应行号',()=>{
  const d=check('开头\n原文\n中间\n结尾\n','开头\n改写\n新行\n中间\n结尾\n')
  assert.deepEqual(diffPage(d,0,false).rows.map(r=>[r.kind,r.old,r.next]),[
    ['equal',1,1],['delete',2,undefined],['insert',undefined,2],
    ['insert',undefined,3],['equal',3,4],['equal',4,5]
  ])
  const duplicate=check('a\na\nx\na\n','a\na\na\n')
  assert.equal(duplicate.removed,1)
  assert.equal(duplicate.added,0)
})

test('大量相同上下文可展开，翻页不漏行或重复行',()=>{
  const old=Array.from({length:1400},(_,k)=>'行 '+k+'\n')
  const after=[...old]
  for(const i of [0,100,800,1399])after[i]='改 '+i+'\n'
  const d=check(old.join(''),after.join(''))
  assert.equal(d.added,4)
  assert.equal(d.removed,4)
  assert.equal(d.coarse,false)
  const folded=diffPage(d,0,false)
  assert.ok(folded.hidden>1200)
  assert.ok(folded.rows.some(r=>r.kind==='gap'))
  const all=Array.from({length:diffPage(d,0,true).pages},(_,p)=>diffPage(d,p,true).rows).flat()
  assert.equal(all.length,1404)
  assert.deepEqual(all.filter(r=>r.old).map(r=>r.text),old)
  assert.deepEqual(all.filter(r=>r.next).map(r=>r.text),after)
})

test('超大重复文本按整段展示并限制单页大小',()=>{
  const d=check('\n'.repeat(256*1024),'x\n'.repeat(128*1024))
  assert.equal(d.coarse,true)
  assert.equal(d.spans.length,2)
  const first=diffPage(d,0,false)
  assert.equal(first.rows.length,160)
  const last=diffPage(d,first.pages-1,false)
  assert.equal(last.rows.at(-1).next,128*1024)
})
