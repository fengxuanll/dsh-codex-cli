'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

test('stock DSH model provider; owner-only cold resume never wakes ordinary sessions',async t=>{
  const {apply}=await import('../index.mjs')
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
    llm:{registerAdapter(ids){assert.deepEqual(ids,['codex-cli'])}},invocation:{peer},agents:{get(){}},
    effect:async f=>disposers.push(await f()),on(){},provide:(key,value)=>{bridge=value},
    typert:{register:({invocations})=>assert.deepEqual(invocations.map(i=>i.method),['rpc'])},
    sessionQuery:{observeSession:id=>({projections:{values:{modelSelection:{next:{provider:id}}}},[Symbol.dispose]:()=>released.push(id)})},
    sessionController:{resolveAgent:id=>{resumed.push(id);return {agent:{id,model:{current:()=>({provider:id})},session:{}}}}},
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

test('owner can hide every Codex model, persist the change, and restore without waking a session', async t => {
  const { apply } = await import('../index.mjs')
  const transport = require('../transport')
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'codex visibility '))
  const previous = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = dir
  const connect = transport.connect
  transport.connect = async () => ({
    async call(method, { cursor }) {
      assert.equal(method, 'model/list')
      return cursor === undefined
        ? { data: [{ model: 'one' }, { model: 'internal', hidden: true }], nextCursor: 'next' }
        : { data: [{ model: 'two', displayName: 'Two' }] }
    },
    async close() {},
  })
  const disposers = [], events = []
  async function stop() { while (disposers.length) await disposers.pop()() }
  t.after(async () => {
    await stop()
    transport.connect = connect
    if (previous === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previous
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const controller = new AbortController()
  const peer = { principal: { kind: 'owner' }, interactions: 'answer', signal: controller.signal,
    ctx: { fiber: { parent: { fiber: { runtime: { name: 'host-authentication-desktop' } } } } } }
  let adapter, bridge
  const start = () => apply({
    llm: { registerAdapter(_, value) { adapter = value } },
    invocation: { peer },
    agents: { get() { assert.fail('Model settings do not access sessions') } },
    effect(fn) { disposers.push(fn()) }, on() {}, provide(_, value) { bridge = value },
    emit(...event) { events.push(event) }, typert: { register() {} },
  })
  const list = () => bridge.rpc('', 'listModelVisibility', {})
  const save = changes => bridge.rpc('', 'saveModelVisibility', { changes })
  const shown = [{ id: 'one', name: 'one', visible: true }, { id: 'two', name: 'Two', visible: true }]
  const hidden = shown.map(model => ({ ...model, visible: false }))
  await start()
  assert.deepEqual(await list(), shown)
  assert.deepEqual((await adapter.listModels()).map(model => model.id), ['one', 'two'])
  peer.principal.kind = 'guest'
  await assert.rejects(list(), /owner/)
  await assert.rejects(save(hidden), /owner/)
  peer.principal.kind = 'owner'
  await assert.rejects(save([{ id: 'one', visible: false }, { id: 'internal', visible: true }]), /Invalid/)
  await assert.rejects(save([hidden[0], hidden[0]]), /Invalid/)
  assert.deepEqual(await list(), shown)
  assert.deepEqual(await save(hidden), hidden)
  assert.deepEqual(await adapter.listModels(), [])
  assert.equal((await adapter.resolveModel('codex-cli', 'one')).id, 'one')
  assert.deepEqual(await save(hidden), hidden)
  assert.deepEqual(events, [['llm/models-updated', 'codex-cli']])
  await stop()
  await start()
  assert.deepEqual(await list(), hidden)
  assert.deepEqual(await adapter.listModels(), [])
  assert.deepEqual(await save([shown[0]]), [shown[0], hidden[1]])
  assert.deepEqual((await adapter.listModels()).map(model => model.id), ['one'])
  assert.deepEqual(await save(shown), shown)
  assert.deepEqual((await adapter.listModels()).map(model => model.id), ['one', 'two'])
})
