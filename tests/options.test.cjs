const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {policy,flags}=require('../packages/workbuddy/selection.cjs');
const {catalog}=require('../packages/workbuddy/workbuddy-extension/service.cjs');
const item={id:'example',available:true,thinkingLevels:['low','high'],contextWindows:[100,200]};
const data={items:[item,{...item,id:'second'}],default:'second'};
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cross-options-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return {wb:policy('workbuddy',root),rc:policy('raccoon',root)};
}
test('Model discovery excludes nonpublic SDK fields and lists context separately from output',async()=>{
 const sample=require('node:crypto').randomUUID();
 const result=await catalog({models:{list:async()=>({items:[{id:'example',apiKey:sample,url:sample,isDefault:true,
  reasoning:{supportedEfforts:['low','high'],canDisableThinking:true},contextWindow:{defaultLength:200,supportedLengths:[100,200]},maxOutputTokens:90}]})}});
 assert.equal(result.default,'example');
 assert.deepEqual(result.items[0].contextWindows,[100,200]);
 assert.equal(result.items[0].maxOutputTokens,90);
 assert.deepEqual(result.items[0].thinkingLevels,['disabled','low','high']);
 assert.ok(!JSON.stringify(result).includes(sample));
});
test('No implicit memory or fallback on missing or ambiguous defaults',t=>{
 const {wb}=fixture(t);
 assert.equal(wb.resolve(data).model,'second');
 assert.throws(()=>wb.resolve({...data,default:null}),/unique default/);
 assert.throws(()=>wb.resolve(data,{model:'invisible'}),/unavailable/);
 assert.throws(()=>wb.resolve(data,{thinking:'max'}),/thinking/);
 assert.throws(()=>wb.resolve(data,{contextWindow:101}),/contextWindow/);
 assert.equal(wb.saved(),null);
});
test('Save, isolate by product, reject stale options, forget',t=>{
 const {wb,rc}=fixture(t);
 const input={model:'example',thinking:'low',contextWindow:100};
 const choice=wb.resolve(data,input);
 assert.deepEqual(flags(choice),['--model','example','--thinking','low','--context-window','100']);
 assert.throws(()=>wb.record(choice,{modelCheck:'unverified'}));
 assert.equal(wb.saved(),null);
 wb.record(choice,{...input,modelCheck:'verified',runId:'test',answer:'ok'});
 assert.deepEqual(wb.saved(),input);
 assert.equal(rc.saved(),null);
 assert.equal(wb.resolve(data).selectionSource,'saved');
 assert.equal(wb.resolve(data,{model:'second'}).thinking,undefined);
 assert.throws(()=>wb.resolve({...data,items:[data.items[1]]}),/unavailable/);
 wb.forget();assert.equal(wb.saved(),null);
});
test('A continuation cannot discard its prior settings',t=>{
 const {rc}=fixture(t);
 const prior={model:'example',runId:'original',modelCheck:'verified',thinking:'high',contextWindow:200};
 assert.equal(rc.resolve(data,{after:'original'},prior).contextWindow,200);
 for(const override of [{model:'second'},{after:'stale'},{thinking:'low'},{contextWindow:100}])
   assert.throws(()=>rc.resolve(data,{after:'original',...override},prior));
});
test('Standalone adapter selection policies remain identical',()=>{
 const load=id=>fs.readFileSync(path.resolve(__dirname,'../packages',id,'selection.cjs'),'utf8');
 assert.equal(load('workbuddy'),load('raccoon'));
});
