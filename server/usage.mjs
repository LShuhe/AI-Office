// Provider counts and text-size estimates must never be mixed or billed as one.
function approximate(text){
  let units=0
  for(const c of text)units+=c.codePointAt(0)<128?1:4
  return Math.ceil(units/4)
}

export function recordUsage({job,step,chat,member},model,system,prompt,reply){
  const owner=step||chat
  const rows=owner.usage??=[]
  let row=rows.find(r=>r.member===member.id&&r.provider===member.provider&&r.model===model)
  if(!row){
    row={member:member.id,name:member.name,provider:member.provider,model,
      reported:0,estimated:0,input:0,output:0,estimateIn:0,estimateOut:0}
    rows.push(row)
  }
  const {input,output}=reply.usage||{}
  if([input,output].every(n=>Number.isSafeInteger(n)&&n>=0)){
    row.reported++
    row.input+=input
    row.output+=output
    if(job){
      job.input+=input
      job.output+=output
      step.inputTokens=(step.inputTokens||0)+input
      step.outputTokens=(step.outputTokens||0)+output
    }
  }else{
    row.estimated++
    row.estimateIn+=approximate(system+'\n\n'+prompt)
    row.estimateOut+=approximate(reply.text)
  }
}
