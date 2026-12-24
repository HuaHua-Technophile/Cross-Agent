'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const files=['extension.json','distribution.request.json','service.cjs','index.html','entry.js'];
const marker='.cross-agent-owner.json';
const sha=body=>crypto.createHash('sha256').update(body).digest('hex');
function plain(p){
  const stat=fs.lstatSync(p,{throwIfNoEntry:false});
  if(stat?.isSymbolicLink())throw Error('Link refused: '+p);
  return stat;
}
function under(root,...parts){
  let p=path.resolve(root);
  plain(p);
  for(const part of parts){p=path.join(p,part);plain(p)}
  return p;
}
function locations(profile=os.homedir()){
  return {ext:under(profile,'.workbuddy','extensions-dev','cross-agent-local'),
    data:under(profile,'AppData','Local','Cross-Agent','oss-workbuddy')};
}
function expected(){
  return Object.fromEntries(files.map(f=>[f,sha(fs.readFileSync(path.join(__dirname,'workbuddy-extension',f)))]));
}
function inspect(profile){
  const {ext,data}=locations(profile);
  if(!plain(ext)&&!plain(data))return {installed:false};
  const manifest=under(ext,marker);
  if(!plain(manifest)||!plain(under(data,marker)))throw Error('Unmanaged WorkBuddy extension or data exists. Nothing overwritten.');
  const owner=JSON.parse(fs.readFileSync(manifest));
  if(owner.id!=='cross-agent-workbuddy/1'||fs.readFileSync(path.join(data,marker),'utf8')!==owner.instance)
    throw Error('WorkBuddy installation markers disagree');
  const known=expected();
  for(const file of [...files,'public.pem']){
    const p=under(ext,file);
    if(!plain(p)?.isFile()||sha(fs.readFileSync(p))!==owner.hashes[file]||
        (file!=='public.pem'&&known[file]!==owner.hashes[file]))throw Error('Modified or different extension: '+file);
  }
  const key=under(data,'private.pem');
  if(!plain(key)?.isFile()||crypto.createPublicKey(fs.readFileSync(key)).export({type:'spki',format:'pem'})!==fs.readFileSync(path.join(ext,'public.pem'),'utf8'))
    throw Error('Key mismatch');
  return {installed:true};
}
function install(profile){
  const {ext,data}=locations(profile);
  if(inspect(profile).installed)return {changed:false};
  const instance=crypto.randomUUID();
  const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
  const owned=[];
  try{
    for(const dir of [data,ext]){
      fs.mkdirSync(path.dirname(dir),{recursive:true});
      fs.mkdirSync(dir,{mode:0o700});owned.push(dir);
    }
    for(const folder of ['inbox','used','receipts'])fs.mkdirSync(path.join(data,folder),{mode:0o700});
    const write=(dir,name,value)=>fs.writeFileSync(path.join(dir,name),value,{flag:'wx',mode:0o600});
    write(data,'private.pem',privateKey.export({type:'pkcs8',format:'pem'}));
    write(data,marker,instance);
    const pub=publicKey.export({type:'spki',format:'pem'});
    write(ext,'public.pem',pub);
    const hashes={...expected(),'public.pem':sha(pub)};
    for(const file of files.slice(1))write(ext,file,fs.readFileSync(path.join(__dirname,'workbuddy-extension',file)));
    write(ext,marker,JSON.stringify({id:'cross-agent-workbuddy/1',instance,hashes}));
    write(ext,files[0],fs.readFileSync(path.join(__dirname,'workbuddy-extension',files[0])));
    inspect(profile);
    return {changed:true,restartWorkBuddy:true};
  }catch(err){
    for(const dir of owned.reverse()){
      for(const file of [...files,'private.pem','public.pem',marker]){
        const p=path.join(dir,file);if(plain(p)?.isFile())fs.unlinkSync(p);
      }
      for(const sub of ['inbox','used','receipts'])removeEmpty(path.join(dir,sub));
      removeEmpty(dir);
    }
    throw err;
  }
}
function removeEmpty(dir){
  if(plain(dir)?.isDirectory()&&!fs.readdirSync(dir).length)fs.rmdirSync(dir);
}
function removalPlan(profile){
  const {ext,data}=locations(profile);
  if(!inspect(profile).installed)return [];
  const plan=[];
  for(const [dir,allowed] of [[ext,[...files,marker,'public.pem']],[data,[marker,'private.pem','used','inbox','receipts']]]){
    if(fs.readdirSync(dir).some(name=>!allowed.includes(name)))throw Error('Unrecognized files. Preserved: '+dir);
  }
  for(const [sub,pattern] of [['used',/^[a-f0-9]{32}-(create|send)$/],['receipts',/^(?:[a-f0-9]{32}\.json|[a-f0-9-]{36}-(new|[a-f0-9]{32})\.turn)$/],['inbox',null]]){
    const dir=under(data,sub);
    for(const file of fs.readdirSync(dir)){
      if(!pattern?.test(file)||!plain(under(dir,file))?.isFile())throw Error('Pending or unknown WorkBuddy state. Preserved.');
      plan.push(path.join(dir,file));
    }
  }
  return [path.join(ext,'extension.json'),...plan,...files.slice(1).map(f=>path.join(ext,f)),path.join(ext,'public.pem'),
    path.join(data,'private.pem'),path.join(ext,marker),path.join(data,marker)];
}
function uninstall(profile){
  const plan=removalPlan(profile);
  if(!plan.length)return {changed:false};
  const {ext,data}=locations(profile);
  for(const f of plan)fs.unlinkSync(f);
  for(const sub of ['inbox','used','receipts'])removeEmpty(path.join(data,sub));
  removeEmpty(ext);removeEmpty(data);
  return {changed:true};
}
module.exports={inspect,install,uninstall,removalPlan,locations};
