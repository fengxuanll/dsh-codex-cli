'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createBackend } = require('../backend')
const transport = require('../transport')
const git = require('../git')

const message = [{ source: {kind:'user'}, content:[{type:'text',text:'hello'},{type:'image',attachment:{}},{type:'file',attachment:{name:'a.txt'}}] }]
const approval = 'item/commandExecution/requestApproval'
test('independent sessions, stream, answer isolation, stop, crash recovery and disable', async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'backend test '))
  const previous = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = dir
  t.mock.method(git, 'snapshot', async () => undefined)
  const ctx = { workingDirectory: {get:()=>dir,host:()=>null}, attachments:{imageHostPath:()=>path.join(dir,'i.jpg'),fileHostPath:()=>path.join(dir,'a.txt')} }
  const approvals = []
  ctx.connection = { allowsRemoteAuthorities: false }
  ctx.approval = { request(request) {
    const { promise, resolve } = Promise.withResolvers()
    approvals.push({ request, resolve })
    return promise
  } }
  let backend = createBackend(ctx)
  t.after(async () => {
    await backend.dispose()
    if (previous) process.env.LOCALAPPDATA = previous
    else delete process.env.LOCALAPPDATA
    fs.rmSync(dir,{recursive:true,force:true})
  })
  const a = {id:'one'}, b = {id:'two'}
  const act = (agent, name='state', args)=>backend.action(agent,name,args)
  const threads = new Map(), sessions = new Map()
  const quota = Promise.withResolvers()
  let quotaReads = 0
  t.mock.method(transport, 'readRateLimits', async ({ signal }) => {
    assert.equal(signal.aborted, false)
    quotaReads++
    await quota.promise
    return {ordinaryUsageAllowed:false,accountId:'private',rateLimits:{primary:{usedPercent:100,windowDurationMins:300,resetsAt:123}}}
  })
  let starts = 0, drop = false
  t.mock.method(transport,'connect',async opts=>{
    let thread, turn
    function event(method,p) {opts.onEvent(method,{threadId:thread.id,turnId:turn.id,...p})}
    function finish(status='completed') { turn.status=status;event('turn/completed',{turn:{...turn,items:[]}}) }
    return {close:opts.onClose ?? (() => {}),async call(name,p){
      if(name==='model/list') return {data:[{model:'test',defaultReasoningEffort:'low'}]}
      if(name==='thread/start'||name==='thread/resume') {
        thread = p.threadId ? threads.get(p.threadId) : {id:randomUUID(),turns:[],status:{type:'idle'}}
        threads.set(thread.id,thread)
        sessions.set(thread.id,{opts,finish,event})
        return {thread:structuredClone(thread),cwd:dir,model:p.model,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'workspaceWrite',networkAccess:false,writableRoots:[],excludeTmpdirEnvVar:true,excludeSlashTmp:true}}
      }
      if(name==='turn/start') {
        starts++
        assert.equal(p.input[1].type,'localImage');assert.match(p.input[2].text,/a.txt/)
        turn={id:randomUUID(),items:[],status:'inProgress'}
        thread.turns.push(turn)
        if(drop){opts.onClose();throw Error('lost ack')}
        event('turn/started',{turn:structuredClone(turn)})
        event('item/started',{item:{type:'agentMessage',id:'msg',text:''}})
        event('item/agentMessage/delta',{itemId:'msg',delta:'streamed'})
        return {turn}
      }
      if(name==='turn/interrupt'){finish('interrupted');return {}}
      if(name==='turn/steer'){assert.equal(p.expectedTurnId,turn.id);return {}}
      throw Error(name)
    }}
  })
  const send = (agent,controller=new AbortController())=>backend.run(agent,message,controller.signal)
  async function active(agent){
    for(let i=0;i<500;i++){
      const state=await act(agent)
      if(state.turns.at(-1)?.status==='inProgress') return state
      await new Promise(r=>setTimeout(r,10))
    }
    assert.fail('no active turn')
  }
  const stop=new AbortController()
  const quotaA = act(a,'limits'), quotaB = act(b,'limits')
  const first=send(a), second=send(b,stop)
  const [one,two]=await Promise.all([active(a),active(b)])
  quota.resolve()
  const expectedQuota = {allowed:false,windows:[{usedPercent:100,windowDurationMins:300,resetsAt:123}]}
  assert.deepEqual(await Promise.all([quotaA,quotaB]),[expectedQuota,expectedQuota])
  assert.deepEqual(await act(a,'limits'),expectedQuota)
  assert.equal(quotaReads,1)
  assert.notEqual(one.threadId,two.threadId)
  assert.equal(one.turns[0].items[0].text,'streamed')
  assert.equal(await act(a,'state',{revision:one.revision}),null)
  const peer=sessions.get(one.threadId), replies=[]
  const params={threadId:one.threadId,turnId:one.turns[0].id}
  const respond=x=>!!replies.push(x)
  peer.opts.onRequest(approval,params,respond,1)
  assert.equal(approvals[0].request.agent, a)
  assert.match(approvals[0].request.displayReason.en, /cwd/)
  assert.equal((await act(a)).requests.length,0)
  approvals[0].resolve('rejected')
  await Promise.resolve()
  peer.opts.onRequest(approval,params,respond,2)
  peer.event('approval/timeout',{requestId:2})
  assert.equal(approvals[1].request.signal.aborted,true)
  approvals[1].resolve('allowed-once')
  peer.opts.onRequest('item/fileChange/requestApproval',params,respond,3)
  assert.match(approvals[2].request.toolName, /File changes/)
  approvals[2].resolve('allowed-once')
  await Promise.resolve()
  assert.deepEqual(replies,[{decision:'decline'},{decision:'accept'}])
  ctx.connection.allowsRemoteAuthorities = true
  await peer.opts.onRequest(approval,params,respond,5)
  assert.equal(approvals.length,3)
  assert.deepEqual(replies.at(-1),{decision:'decline'})
  ctx.connection.allowsRemoteAuthorities = false
  const question = 'item/tool/requestUserInput'
  ctx.userQuestions = { async ask(request) {
    assert.equal(request.agent, a)
    assert.equal(request.signal.aborted, false)
    assert.deepEqual(request.questions.map(q => q.id), ['pick', 'text'])
    return { answers: [
      { id: 'pick', selected: ['A'] },
      { id: 'text', selected: [], custom: '444' },
    ] }
  } }
  await peer.opts.onRequest(question,{...params,questions:[
    {id:'pick',question:'Pick one',options:[{label:'A (Recommended)'}]},
    {id:'text',question:'Enter text'},
  ]},respond,6)
  assert.deepEqual(replies.at(-1),{answers:{pick:{answers:['A (Recommended)']},text:{answers:['444']}}})
  assert.equal((await act(a)).requests.length,0)
  peer.opts.onRequest(question,{...params,questions:[{id:'q',isSecret:true,options:[{label:'A'}]}]},respond,4)
  const q=(await act(a)).requests[0].id
  await assert.rejects(act(b,'answer',{id:q,decision:'accept'}))
  const submit=answers=>act(a,'answer',{id:q,decision:'accept',answers:{q:{answers}}})
  await assert.rejects(submit([]),/回答/)
  await assert.rejects(submit(['stale']),/回答/)
  await submit(['A'])
  assert.deepEqual(replies.at(-1),{answers:{q:{answers:['A']}}})
  await act(a,'steer',{text:'extra'})
  peer.finish(); assert.equal(await first,'streamed')
  stop.abort(); await assert.rejects(second,/interrupted/)
  await backend.dispose(); backend=createBackend(ctx)
  assert.equal((await act(a,'connect')).threadId,one.threadId)
  drop=true
  await assert.rejects(send(a),/lost ack/)
  await backend.dispose(); backend=createBackend(ctx)
  assert.equal((await act(a,'sync')).status,'unknown')
  await assert.rejects(send(a),/重复/)
  assert.equal(starts,3)
  drop=false
  const pending=send(b)
  await active(b)
  const rejected=assert.rejects(pending,/中断/)
  await backend.dispose(); await rejected
  await assert.rejects(send(b),/活动会话/)
})
