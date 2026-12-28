// Include terminators so a changed newline, final blank line or BOM can be reviewed.
const lines=(text:string)=>text.match(/[^\r\n]+(?:\r\n?|\n)?|\r\n?|\n/g)??[]

export type Change='equal'|'delete'|'insert'
export type Span={kind:Change;from:number;to:number;length:number}
export type Diff={oldLines:string[];newLines:string[];spans:Span[];added:number;removed:number;coarse:boolean}

// Patience anchors partition long files into small gaps. Only lines occurring
// once on both sides are candidates. Keep the longest ordered subsequence.
function unique(lines:string[],start:number,end:number){
  const found=new Map<string,number>()
  for(let i=start;i<end;i++)found.set(lines[i],found.has(lines[i])?-1:i)
  return found
}

function anchors(a:string[],i:number,endA:number,b:string[],j:number,endB:number){
  const left=unique(a,i,endA),right=unique(b,j,endB)
  type Match={x:number;y:number;prev?:Match}
  const tails:Match[]=[]
  for(const [text,x] of left){
    const y=right.get(text)
    if(x<0||y===undefined||y<0)continue
    let lo=0,hi=tails.length
    while(lo<hi){
      const mid=(lo+hi)>>>1
      if(tails[mid].y<y)lo=mid+1
      else hi=mid
    }
    tails[lo]={x,y,prev:tails[lo-1]}
  }
  const result:Match[]=[]
  for(let t=tails.at(-1);t;t=t.prev)result.push(t)
  return result.reverse()
}

export function lineDiff(before:string|null,content:string):Diff{
  const a=lines(before??''),b=lines(content)
  const spans:Span[]=[]
  let i=0,j=0,added=0,removed=0,coarse=false
  // Bound the sum of all LCS tables to four MiB, even for repeated lines.
  let budget=1_048_576
  function push(kind:Change,length:number){
    if(!length)return
    const last=spans.at(-1)
    if(last?.kind===kind)last.length+=length
    else spans.push({kind,from:i,to:j,length})
    if(kind!=='insert')i+=length
    else added+=length
    if(kind!=='delete')j+=length
    else removed+=length
  }
  function gap(endA:number,endB:number,split:boolean){
    let head=0,tail=0
    while(i+head<endA&&j+head<endB&&a[i+head]===b[j+head])head++
    push('equal',head)
    while(i<endA&&j<endB&&a[endA-1]===b[endB-1]){tail++;endA--;endB--}
    const m=endA-i,n=endB-j,width=n+1,cells=(m+1)*width
    if(m&&n&&cells<=budget){
      budget-=cells
      const table=new Uint32Array(cells)
      for(let x=m-1;x>=0;x--)for(let y=n-1;y>=0;y--){
        const k=x*width+y
        table[k]=a[i+x]===b[j+y]?1+table[k+width+1]:Math.max(table[k+width],table[k+1])
      }
      const from=i,to=j
      while(i<endA&&j<endB){
        const k=(i-from)*width+j-to
        if(a[i]===b[j])push('equal',1)
        else push(table[k+width]>=table[k+1]?'delete':'insert',1)
      }
    }else if(m&&n&&split){
      const matches=anchors(a,i,endA,b,j,endB)
      if(matches.length){
        for(const match of matches){
          gap(match.x,match.y,false)
          push('equal',1)
        }
        gap(endA,endB,false)
      }
    }
    // An oversized, unanchored gap is represented as a replacement.
    // No content is discarded and both originals remain reconstructable.
    if(i<endA&&j<endB)coarse=true
    push('delete',endA-i)
    push('insert',endB-j)
    push('equal',tail)
  }
  gap(a.length,b.length,true)
  return {oldLines:a,newLines:b,spans,added,removed,coarse}
}

// Only materialise the visible page. Large runs of identical text cost one
// placeholder plus the neighbouring context rather than one element per line.
type Row={kind:Change;old?:number;next?:number;text:string}|{kind:'gap';length:number}
export function diffPage(diff:Diff,page:number,unfold:boolean){
  const perPage=160
  const start=page*perPage,rows:Row[]=[]
  let total=0,hidden=0
  const visible=()=>total>=start&&rows.length<perPage
  function emit(span:Span,offset:number,count:number){
    const {kind,from,to}=span
    for(let k=Math.max(start-total,0);k<count&&rows.length<perPage;k++){
      const old=from+offset+k,next=to+offset+k
      rows.push({kind,old:kind==='insert'?undefined:old+1,next:kind==='delete'?undefined:next+1,
        text:kind==='delete'?diff.oldLines[old]:diff.newLines[next]})
    }
    total+=count
  }
  for(const span of diff.spans){
    if(!unfold&&span.kind==='equal'&&span.length>9){
      const length=span.length-6
      emit(span,0,3)
      if(visible())rows.push({kind:'gap',length})
      total++;hidden+=length
      emit(span,span.length-3,3)
    }else emit(span,0,span.length)
  }
  return {rows,pages:Math.max(1,Math.ceil(total/perPage)),hidden}
}
