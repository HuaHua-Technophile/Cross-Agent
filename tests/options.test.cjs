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

test('New tasks require a separate confirmed setup, even with a desktop default or explicit overrides',t=>{
 const {wb,rc}=fixture(t);
 const choice={model:'example',thinking:'high',contextWindow:200};
 assert.equal(wb.describe(data).configured,false);
 for(const req of [{},choice,{...choice,remember:true}])assert.throws(()=>wb.forSend(data,req),/SETUP_REQUIRED/);
 assert.throws(()=>wb.configure(data,choice),/confirmation/);
 assert.throws(()=>wb.configure(data,{...choice,thinking:undefined,confirmed:true}),/thinking/);
 assert.throws(()=>wb.configure(data,{...choice,contextWindow:999,confirmed:true}),/contextWindow/);
 assert.throws(()=>wb.configure(data,{...choice,confirmed:true,task:'unexpected'}));
 assert.equal(wb.saved(),null);
 assert.deepEqual(wb.configure(data,{...choice,confirmed:true}).saved,choice);
 assert.equal(wb.describe(data).configured,true);
 assert.deepEqual(wb.forSend(data),{...choice,selectionSource:'saved'});
 assert.equal(wb.forSend(data,{model:'example'}).thinking,'high');
 assert.equal(wb.forSend(data,{thinking:'low'}).contextWindow,200);
 assert.equal(wb.forSend(data,{model:'second'}).contextWindow,undefined);
 assert.deepEqual(wb.saved(),choice);
 assert.equal(rc.describe(data).configured,false);
 const removed={items:[item].map(x=>({...x,contextWindows:[100]}))};
 assert.equal(wb.describe(removed).configured,false);
 assert.throws(()=>wb.forSend(removed,choice),/SETUP_REQUIRED/);
 wb.forget();
 assert.throws(()=>wb.forSend(data),/SETUP_REQUIRED/);
 assert.equal(wb.forSend(data,{after:'prior'},{...choice,modelCheck:'verified',runId:'prior'}).selectionSource,'session');
});
test('Do not fabricate unsupported settings',t=>{
 const {wb}=fixture(t);
 const cat={items:[{id:'limited',available:true,thinkingLevels:[],contextWindows:[]}]};
 wb.configure(cat,{model:'limited',confirmed:true});
 assert.deepEqual(flags(wb.forSend(cat)),['--model','limited']);
 assert.throws(()=>wb.configure(cat,{model:'limited',thinking:'high',confirmed:true}),/thinking/);
});
