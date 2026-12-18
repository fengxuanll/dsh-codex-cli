'use strict'
// Explicit opt-in: uses the signed-in CLI and consumes model quota. No remote or push.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { createBackend } = require('../backend')
const base = require('node:os').tmpdir()
const resume = process.argv[2] === '--resume' || process.argv[2] === '--inspect'
const temp = resume ? fs.realpathSync(process.argv[3]) : fs.mkdtempSync(path.join(base, 'DSH Codex live '))
assert.equal(path.relative(fs.realpathSync(base),path.dirname(temp)), '')
assert.match(path.basename(temp),/^DSH Codex live [\w-]{6}$/)
process.env.LOCALAPPDATA = temp
let cwd = path.join(temp, resume ? 'demo-fix-sum' : 'demo')
function git(...args) { return execFileSync('git', args, {cwd, encoding:'utf8'}).trim() }
if (!resume) {
fs.mkdirSync(cwd)
git('init','-q','-b','main')
git('config','user.email','test@example.invalid')
git('config','user.name','DSH Test')
fs.writeFileSync(path.join(cwd,'sum.js'), 'module.exports = (a, b) => a - b\n')
git('add','sum.js'); git('commit','-qm','fixture')
}
const agent = {id:resume ? process.argv[4] : randomUUID(),session:{}}
assert.match(agent.id,/^[a-f0-9-]{36}$/)
const ctx = {workingDirectory:{get:()=>cwd,host:()=>undefined,set:async (_,p)=>cwd=p}}
let backend = createBackend(ctx)
const act = (name,args)=>backend.action(agent,name,args)
async function run(text) {
  const signal = AbortSignal.timeout(120000)
  const seen = new Set()
  const poll = setInterval(async ()=>{
    const {requests,turns} = await act('state')
    for(const r of requests) {
      if(seen.has(r.id)) continue
      seen.add(r.id)
      console.log('declining',r.method)
      await act('answer',{id:r.id,decision:'decline'})
    }
    for(const i of turns.at(-1)?.items || []) if(!seen.has(i.id)) {seen.add(i.id);console.log(i.type)}
  },500)
  try { console.log((await backend.run(agent,[{source:{kind:'user'},content:[{type:'text',text}]}],signal)).slice(0,200)) }
  finally {clearInterval(poll)}
}
async function main(){
  if (!resume) {
  await act('worktree',{branch:'fix-sum'})
  await act('settings',{model:process.argv[2] || 'gpt-6.3-astra',effort:'low'})
  console.log('fixture',cwd)
  console.log(`Inspect after restart: node test/live.cjs --inspect "${temp}" ${agent.id}`)
  await run('Fix the subtraction bug in sum.js using apply_patch. Only touch this file. Do not commit. Reply briefly.')
  const {threadId,turns}=await act('state')
  const diff=await act('diff',{turnId:turns.at(-1).id})
  assert.match(diff,/\+.*a \+ b/)
  await backend.dispose(); backend=createBackend(ctx)
  const restored=await act('connect')
  assert.equal(restored.threadId,threadId);assert.ok(restored.turns.length)
  } else {
    const previous=await act('state')
    assert.ok(previous.threadId)
    const restored=await act('sync')
    assert.equal(restored.threadId,previous.threadId)
    console.log('Recovered:',restored.status,restored.turns.map(t=>[t.status,t.hasDiff]))
    if(process.argv[2]==='--inspect') return
    assert.ok(['completed','failed','interrupted'].includes(restored.status))
    assert.equal(git('branch','--show-current'),'fix-sum')
    assert.equal(git('remote'),'')
  }
  const {diffRows,insertComment}=require('../client')
  const first=(await act('state')).turns.find(t=>t.hasDiff)
  const row=diffRows(await act('diff',{turnId:first.id})).find(r=>r.file==='sum.js' && r.text.startsWith('+'))
  assert.ok(row)
  let draft
  insertComment({captureInsertion:()=>({end:0}),insertText:value=>{draft=value}},row,'Add a short // explanatory comment above the function. Run node -e "if(require(\'./sum\')(2,3)!==5)process.exit(1)". Do not commit.')
  await run(draft)
  const source=fs.readFileSync(path.join(cwd,'sum.js'),'utf8')
  assert.match(source,/^\/\/[^\r\n]*\r?\nmodule.exports = \(a, b\) => a \+ b;?\s*$/)
  assert.ok((await act('state')).turns.at(-1).items.some(i=>i.type==='commandExecution' && /node.*require/.test(i.command) && i.exitCode===0))
  const args={message:'Fix addition', paths:['sum.js']}
  const preview=await act('commit',args)
  await act('commit',{...args,preview,confirm:true})
  assert.equal(git('log','-1','--format=%s'),args.message)
  console.log('PASS: worktree, Codex, diff, restored thread, review, test, local commit')
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>backend.dispose())
