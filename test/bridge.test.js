'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

test('no unpatched preset; owner-only cold resume never wakes ordinary sessions',async t=>{
  const {apply}=await import('../index.mjs')
  await apply({agentLoop:{},logger:{warn(){}}})
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'codex bridge '))
  const previous=process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA=dir
  const disposers=[],resumed=[],released=[]
  const controller=new AbortController()
  const peer={principal:{kind:'owner'},interactions:'answer',signal:controller.signal,ctx:{fiber:{parent:{fiber:{runtime:{name:'host-authentication-desktop'}}}}}}
  let bridge
  t.after(async()=>{
    for(const fn of disposers.reverse())await fn()
    if(previous)process.env.LOCALAPPDATA=previous
    else delete process.env.LOCALAPPDATA
    fs.rmSync(dir,{recursive:true,force:true})
  })
  await apply({
    agentLoop:{codexRouteVersion:1},invocation:{peer},agents:{get(){}},
    effect:async f=>disposers.push(await f()),on(){},provide:(key,value)=>{bridge=value},
    agentPresets:{composedPreset:c=>c.preset,register:({id})=>{assert.equal(id,'codex-cli');return ()=>{}}},
    typert:{register:({invocations})=>assert.deepEqual(invocations.map(i=>i.method),['rpc'])},
    sessionQuery:{observeSession:id=>({projections:{values:{agentPreset:id}},[Symbol.dispose]:()=>released.push(id)})},
    sessionController:{resolveAgent:id=>{resumed.push(id);return {agent:{id,ctx:{preset:id},session:{}}}}},
    workingDirectory:{host(){},get:()=>dir},
  })
  const state=id=>bridge.rpc(id,'state',{})
  peer.principal.kind='guest'
  await assert.rejects(state('codex-cli'),/owner/)
  peer.principal.kind='owner'
  await assert.rejects(state('standard'),/Not a Codex/)
  assert.equal((await state('codex-cli')).status,'idle')
  controller.abort()
  await assert.rejects(state('codex-cli'),/owner/)
  assert.deepEqual(resumed,['codex-cli'])
  assert.deepEqual(released,['standard','codex-cli'])
})
