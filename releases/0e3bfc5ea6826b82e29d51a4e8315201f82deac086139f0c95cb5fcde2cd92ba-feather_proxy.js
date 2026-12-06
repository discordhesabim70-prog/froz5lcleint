const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const PORT = 42099;
const TARGET_URL = `http://127.0.0.1:${PORT}/`;
const MC_DIR = path.join(process.env.APPDATA || 'C:\\Users\\disco\\AppData\\Roaming', '.minecraft');
const FEATHER_VERSIONS_DIR = path.join(MC_DIR, 'feather-versions');
const FEATHER_MODS_DIR = path.join(MC_DIR, 'feather-mods');
const ACTIVE_MODS_DIR = path.join(MC_DIR, 'mods');
const DIGITALINGOT_LIBS_DIR = path.join(MC_DIR, 'libraries', 'java', 'net', 'digitalingot');
const LANG_DIR = path.join(MC_DIR, 'feather', 'assets', 'game', 'lang');

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}
function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

const updateEngine = (() => { const module = {exports:{}};
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const {execFileSync} = require('child_process');

function createUpdater(options) {
  const root=path.resolve(options.root), resources=path.resolve(options.resources);
  const stateDir=path.join(root,'feather','update-state');
  const configPath=path.join(root,'feather','update_config.json');
  const journalPath=path.join(stateDir,'transaction.json');
  const statusPath=path.join(stateDir,'status.json');
  let busy=false;
  let state={phase:'idle',installedVersion:'2.7.8',availableVersion:null,completed:0,total:0,lastChecked:0,error:null,restartRequired:false};
  const defaults={currentVersion:'2.7.8',autoUpdate:true,updateUrl:'https://raw.githubusercontent.com/discordhesabim70-prog/froz5lcleint/main/version.json'};
  const digest=(b,a)=>crypto.createHash(a).update(b).digest('hex');
  function atomic(file,body) { fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.update-tmp';fs.writeFileSync(temp,body);fs.renameSync(temp,file); }
  function json(file,obj){atomic(file,JSON.stringify(obj,null,2));}
  function config(){return fs.existsSync(configPath)?{...defaults,...JSON.parse(fs.readFileSync(configPath,'utf8'))}: {...defaults};}
  function status(patch={}) {state={...state,...patch};json(statusPath,state);return {...state};}
  function newer(a,b){if(!/^\d+\.\d+\.\d+$/.test(a)||!/^\d+\.\d+\.\d+$/.test(b))throw Error('Invalid version');const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++){if(x[i]!==y[i])return x[i]>y[i]}return false;}
  function allowedUrl(value){const u=new URL(value);if(u.protocol!=='https:'||u.hostname!=='raw.githubusercontent.com'||!u.pathname.startsWith('/discordhesabim70-prog/froz5lcleint/')||u.username||u.password)throw Error('Untrusted update URL');return u;}
  function target(relative){
    if(relative==='../../Local/Programs/feather/resources/feather_proxy.js')return path.join(resources,'feather_proxy.js');
    if(typeof relative!=='string'||relative.includes('\\')||relative.includes(':')||relative.split('/').some(p=>p==='..'||p==='')||path.isAbsolute(relative))throw Error('Invalid update path');
    if(!/^(libraries\/java\/net\/digitalingot\/|feather-versions\/|feather-mods\/|mods\/|feather\/feather_proxy\.js$)/.test(relative))throw Error('Unsupported update target');
    const dest=path.resolve(root,relative);if(!dest.startsWith(root+path.sep))throw Error('Update path escapes Minecraft');return dest;
  }
  function fetchOnce(url,limit,redirects=0){
    allowedUrl(url);
    return new Promise((resolve,reject)=>{
      let timer;
      const req=https.get(url,{headers:{'User-Agent':'Prof-Client-Updater','Cache-Control':'no-cache'}},res=>{
        if([301,302,303,307,308].includes(res.statusCode)){
          res.resume();clearTimeout(timer);
          if(redirects>=3)return reject(Error('Too many redirects'));
          try {resolve(fetchOnce(new URL(res.headers.location,url).href,limit,redirects+1));} catch(e){reject(e)}return;
        }
        if(res.statusCode!==200){res.resume();clearTimeout(timer);reject(Error('Update HTTP '+res.statusCode));return;}
        const chunks=[];let size=0;
        res.on('data',chunk=>{size+=chunk.length;if(size>limit){req.destroy(Error('Update exceeds size limit'));return}chunks.push(chunk)});
        res.on('end',()=>{clearTimeout(timer);resolve(Buffer.concat(chunks))});
        res.on('error',e=>{clearTimeout(timer);reject(e)});
        res.on('aborted',()=>{clearTimeout(timer);reject(Error('Interrupted download'))});
      });
      timer=setTimeout(()=>req.destroy(Error('Update download timeout')),30000);
      req.on('error',e=>{clearTimeout(timer);reject(e)});
    });
  }
  const fetch=options.fetch||fetchOnce;
  async function download(url,limit){let last;for(let attempt=0;attempt<3;attempt++){try{return await fetch(url,limit)}catch(e){last=e;if(attempt<2)await new Promise(r=>setTimeout(r,options.retryDelay??500*(attempt+1)))}}throw last;}
  const gameRunning=options.gameRunning||(()=>{
    if(process.platform!=='win32')return false;
    try{return /"javaw?\.exe"/i.test(execFileSync('tasklist.exe',['/FO','CSV','/NH'],{encoding:'utf8',windowsHide:true,timeout:5000}));}
    catch{ return true; }
  });
  function rollback(journal){
    for(const record of [...journal.records].reverse()){
      if(record.existed)atomic(record.dest,fs.readFileSync(record.backup));
      else if(fs.existsSync(record.dest))fs.unlinkSync(record.dest);
    }
    fs.unlinkSync(journalPath);
  }
  function recover(){
    if(fs.existsSync(journalPath)){
      const journal=JSON.parse(fs.readFileSync(journalPath,'utf8'));
      if(journal.committed)fs.unlinkSync(journalPath);else rollback(journal);
      status({phase:'recovered',error:null});
    }
  }
  function validate(manifest){
    if(!manifest||!/^\d+\.\d+\.\d+$/.test(manifest.version)||!Array.isArray(manifest.files)||!manifest.files.length||manifest.files.length>200)throw Error('Invalid update manifest');
    const seen=new Set();
    return manifest.files.map(f=>{
      const dest=target(f.path);allowedUrl(f.url);
      if(seen.has(dest.toLowerCase()))throw Error('Duplicate update target');seen.add(dest.toLowerCase());
      if(!/^[a-f0-9]{40}$/i.test(f.sha1||''))throw Error('Missing SHA-1');
      if(f.sha256&&!/^[a-f0-9]{64}$/i.test(f.sha256))throw Error('Invalid SHA-256');
      if(f.size!==undefined&&(!Number.isSafeInteger(f.size)||f.size<0||f.size>128*1024*1024))throw Error('Invalid file size');
      return {...f,dest};
    });
  }
  function commit(entries,cfg,version,runDir){
    const operations=new Map();
    for(const e of entries){
      // An explicit old manifest mods entry must not activate a version that was not installed.
      if(/^mods\/feather-fabric-/.test(e.path)&&!fs.existsSync(e.dest))continue;
      operations.set(e.dest,e.body);
      if(e.path.startsWith('libraries/')&&/feather-fabric-.*\.jar$/.test(e.path)){
        const basename=path.basename(e.dest).replace(/\.jar$/,'.temp.jar');
        for(const dir of ['mods','feather-mods']){const mirror=path.join(root,dir,basename);if(fs.existsSync(mirror))operations.set(mirror,e.body);}
      }
      if(e.path==='feather/feather_proxy.js'&&fs.existsSync(resources))operations.set(path.join(resources,'feather_proxy.js'),e.body);
    }
    operations.set(configPath,Buffer.from(JSON.stringify({...cfg,currentVersion:version,lastChecked:Date.now()},null,2)));
    const journal={version,committed:false,records:[]};
    for(const [dest] of operations){const backup=path.join(runDir,'backup-'+journal.records.length);const existed=fs.existsSync(dest);if(existed)fs.copyFileSync(dest,backup);journal.records.push({dest,backup,existed});}
    json(journalPath,journal);
    try {
      for(const [dest,body] of operations){if(options.beforeWrite)options.beforeWrite(dest);atomic(dest,body);}
      json(journalPath,{...journal,committed:true});fs.unlinkSync(journalPath);
    }catch(e){try{rollback(journal)}catch(recovery){throw Error(e.message+'; rollback pending: '+recovery.message)}throw e;}
  }
  async function check(force=false){
    if(busy)return {...state};busy=true;
    try{
      recover();const cfg=config();
      status({installedVersion:cfg.currentVersion});
      if(!cfg.autoUpdate&&!force)return status({phase:'disabled'});
      status({phase:'checking',error:null,completed:0,total:0});
      // Older proxies receive only the bootstrap from version.json. The new engine
      // uses its own manifest so legacy clients never apply the full release unsafely.
      const manifestUrl=cfg.updateUrl===defaults.updateUrl?cfg.updateUrl.replace(/version\.json$/,'version-v2.json'):cfg.updateUrl;
      const manifest=JSON.parse((await download(allowedUrl(manifestUrl).href,2*1024*1024)).toString('utf8'));
      const entries=validate(manifest);status({lastChecked:Date.now(),availableVersion:manifest.version});
      if(!newer(manifest.version,cfg.currentVersion))return status({phase:state.restartRequired?'restart-required':'up-to-date'});
      if(gameRunning())return status({phase:'waiting-for-game-exit'});
      const runDir=path.join(stateDir,'update-'+Date.now()+'-'+crypto.randomBytes(4).toString('hex'));fs.mkdirSync(runDir,{recursive:true});
      status({phase:'downloading',total:entries.length});
      for(const e of entries){
        e.body=await download(e.url,128*1024*1024);
        if(digest(e.body,'sha1')!==e.sha1.toLowerCase()||(e.sha256&&digest(e.body,'sha256')!==e.sha256.toLowerCase())||(e.size!==undefined&&e.size!==e.body.length))throw Error('Checksum/size mismatch: '+e.path);
        fs.writeFileSync(path.join(runDir,'download-'+state.completed),e.body);
        status({completed:state.completed+1});
      }
      if(gameRunning())return status({phase:'waiting-for-game-exit'});
      status({phase:'applying'});commit(entries,cfg,manifest.version,runDir);
      return status({phase:'restart-required',installedVersion:manifest.version,restartRequired:true,error:null});
    }catch(e){try{return status({phase:'error',error:e.message})}catch{return {...state,phase:'error',error:e.message}}}
    finally{busy=false;}
  }
  try{recover();state.installedVersion=config().currentVersion;}catch(e){state.phase='error';state.error=e.message;}
  return {check,getStatus:()=>({...state}),getConfig:config};
}
module.exports={createUpdater};

return module.exports.createUpdater({root:MC_DIR,resources:path.join(process.env.LOCALAPPDATA || path.join(MC_DIR,'..','..','Local'),'Programs','feather','resources')});
})();
function getUpdateConfig(){ try {return updateEngine.getConfig();} catch {return {currentVersion:updateEngine.getStatus().installedVersion,autoUpdate:false};} }
function checkForRemoteUpdates(){ return updateEngine.check(); }
setTimeout(checkForRemoteUpdates,3000);
setInterval(checkForRemoteUpdates,30*60*1000);
setInterval(()=>{if(['waiting-for-game-exit','error'].includes(updateEngine.getStatus().phase))checkForRemoteUpdates();},60000);

function patchClassBuffer(buf, targetUrl) {
  const oldStr = "https://mc-webapp.feathermc.com/";
  const oldNeedle = Buffer.concat([Buffer.from([0x01, 0x00, oldStr.length]), Buffer.from(oldStr, 'utf8')]);
  if (buf.indexOf(oldNeedle) === -1) return null;
  const newUrlBuf = Buffer.from(targetUrl, 'utf8');
  const newNeedle = Buffer.concat([Buffer.from([0x01, (newUrlBuf.length >> 8) & 0xff, newUrlBuf.length & 0xff]), newUrlBuf]);
  const parts = [];
  let last = 0, pos = 0;
  while ((pos = buf.indexOf(oldNeedle, last)) !== -1) {
    parts.push(buf.slice(last, pos), newNeedle);
    last = pos + oldNeedle.length;
  }
  parts.push(buf.slice(last));
  return Buffer.concat(parts);
}

function patchFeatherJarBuffer(jarBuf, targetUrl) {
  let eocdPos = -1;
  for (let i = jarBuf.length - 22; i >= Math.max(0, jarBuf.length - 65557); i--) {
    if (jarBuf.readUInt32LE(i) === 0x06054b50) { eocdPos = i; break; }
  }
  if (eocdPos === -1) return { buffer: jarBuf, patchedCount: 0 };

  const totalEntries = jarBuf.readUInt16LE(eocdPos + 10);
  const cdOffset = jarBuf.readUInt32LE(eocdPos + 16);

  let cdPos = cdOffset;
  const localChunks = [];
  const cdChunks = [];
  let currentLocalOffset = 0;
  let patchedCount = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (jarBuf.readUInt32LE(cdPos) !== 0x02014b50) return { buffer: jarBuf, patchedCount: 0 };
    const method = jarBuf.readUInt16LE(cdPos + 10);
    let entryCrc = jarBuf.readUInt32LE(cdPos + 16);
    let compSize = jarBuf.readUInt32LE(cdPos + 20);
    let uncompSize = jarBuf.readUInt32LE(cdPos + 24);
    const nameLen = jarBuf.readUInt16LE(cdPos + 28);
    const cdExtraLen = jarBuf.readUInt16LE(cdPos + 30);
    const commentLen = jarBuf.readUInt16LE(cdPos + 32);
    const localHeaderOffset = jarBuf.readUInt32LE(cdPos + 42);
    const name = jarBuf.slice(cdPos + 46, cdPos + 46 + nameLen).toString('utf8');
    const cdEntryLen = 46 + nameLen + cdExtraLen + commentLen;
    const cdEntryBuf = Buffer.from(jarBuf.slice(cdPos, cdPos + cdEntryLen));

    if (jarBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) return { buffer: jarBuf, patchedCount: 0 };
    const lfhNameLen = jarBuf.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = jarBuf.readUInt16LE(localHeaderOffset + 28);
    const lfhLen = 30 + lfhNameLen + lfhExtraLen;
    const lfhBuf = Buffer.from(jarBuf.slice(localHeaderOffset, localHeaderOffset + lfhLen));
    let compData = jarBuf.slice(localHeaderOffset + lfhLen, localHeaderOffset + lfhLen + compSize);

    if (name.endsWith('.class') && name.startsWith('net/digitalingot/feather/')) {
      try {
        const raw = method === 0 ? compData : zlib.inflateRawSync(compData);
        const patched = patchClassBuffer(raw, targetUrl);
        if (patched) {
          patchedCount++;
          entryCrc = crc32(patched);
          uncompSize = patched.length;
          compData = method === 0 ? patched : zlib.deflateRawSync(patched);
          compSize = compData.length;
          const flags = lfhBuf.readUInt16LE(6) & ~0x0008;
          lfhBuf.writeUInt16LE(flags, 6);
          lfhBuf.writeUInt32LE(entryCrc, 14);
          lfhBuf.writeUInt32LE(compSize, 18);
          lfhBuf.writeUInt32LE(uncompSize, 22);

          cdEntryBuf.writeUInt16LE(flags, 8);
          cdEntryBuf.writeUInt32LE(entryCrc, 16);
          cdEntryBuf.writeUInt32LE(compSize, 20);
          cdEntryBuf.writeUInt32LE(uncompSize, 24);
        }
      } catch (e) {}
    }

    let nextExpected = localHeaderOffset + lfhLen + compSize;
    let trailingDD = Buffer.alloc(0);
    if ((lfhBuf.readUInt16LE(6) & 0x0008) !== 0) {
      trailingDD = jarBuf.readUInt32LE(nextExpected) === 0x08074b50
        ? jarBuf.slice(nextExpected, nextExpected + 16)
        : jarBuf.slice(nextExpected, nextExpected + 12);
    }

    cdEntryBuf.writeUInt32LE(currentLocalOffset, 42);
    localChunks.push(lfhBuf, compData, trailingDD);
    currentLocalOffset += lfhBuf.length + compData.length + trailingDD.length;
    cdChunks.push(cdEntryBuf);
    cdPos += cdEntryLen;
  }

  if (patchedCount === 0) return { buffer: jarBuf, patchedCount: 0 };
  const newCdBuf = Buffer.concat(cdChunks);
  const eocdBuf = Buffer.from(jarBuf.slice(eocdPos));
  eocdBuf.writeUInt32LE(newCdBuf.length, 12);
  eocdBuf.writeUInt32LE(currentLocalOffset, 16);

  return { buffer: Buffer.concat([...localChunks, newCdBuf, eocdBuf]), patchedCount };
}

function scanAndPatchLibraryJars() {
  try {
    if (!fs.existsSync(DIGITALINGOT_LIBS_DIR)) return;
    for (const dirEntry of fs.readdirSync(DIGITALINGOT_LIBS_DIR, { withFileTypes: true })) {
      if (!dirEntry.isDirectory() || !dirEntry.name.startsWith('feather-')) continue;
      const snapDir = path.join(DIGITALINGOT_LIBS_DIR, dirEntry.name, '1.0.0-SNAPSHOT');
      if (!fs.existsSync(snapDir)) continue;
      for (const f of fs.readdirSync(snapDir)) {
        if (!f.endsWith('.jar')) continue;
        const jarPath = path.join(snapDir, f);
        const buf = fs.readFileSync(jarPath);
        const { buffer: patchedBuf, patchedCount } = patchFeatherJarBuffer(buf, TARGET_URL);
        if (patchedCount > 0) {
          if (!fs.existsSync(jarPath + '.bak')) fs.writeFileSync(jarPath + '.bak', buf);
          fs.writeFileSync(jarPath, patchedBuf);
          const newSha = sha1(patchedBuf);
          for (const modDir of [FEATHER_MODS_DIR, ACTIVE_MODS_DIR]) {
            const tempJar = path.join(modDir, f.replace(/\.jar$/, '.temp.jar'));
            if (fs.existsSync(tempJar)) {
              try { fs.unlinkSync(tempJar); } catch (e) {}
              try { fs.writeFileSync(tempJar, patchedBuf); } catch (e) {}
            }
          }
          if (fs.existsSync(FEATHER_VERSIONS_DIR)) {
            for (const vf of fs.readdirSync(FEATHER_VERSIONS_DIR)) {
              if (!vf.endsWith('.json') || vf === 'runtime_index.json') continue;
              const vPath = path.join(FEATHER_VERSIONS_DIR, vf);
              const vContent = fs.readFileSync(vPath, 'utf8');
              if (vContent.includes(f)) {
                const j = JSON.parse(vContent);
                let changed = false;
                for (const list of [j.libraries || [], j.mods || []]) {
                  for (const lib of list) {
                    if (lib.name && lib.name.includes(f)) {
                      lib.sha1 = newSha;
                      if (lib.size !== undefined) lib.size = patchedBuf.length;
                      changed = true;
                    }
                  }
                }
                if (changed) fs.writeFileSync(vPath, JSON.stringify(j), 'utf8');
              }
            }
          }
        }
      }
    }
  } catch (e) {}
}

function scanAndPatchTempMods() {
  for (const modDir of [FEATHER_MODS_DIR, ACTIVE_MODS_DIR]) {
    try {
      if (!fs.existsSync(modDir)) continue;
      for (const f of fs.readdirSync(modDir)) {
        if (!f.startsWith('feather-') || (!f.endsWith('.temp.jar') && !f.endsWith('.jar'))) continue;
        const tempPath = path.join(modDir, f);
        const buf = fs.readFileSync(tempPath);
        const { buffer: patchedBuf, patchedCount } = patchFeatherJarBuffer(buf, TARGET_URL);
        if (patchedCount > 0) {
          try { fs.unlinkSync(tempPath); } catch (e) {}
          try { fs.writeFileSync(tempPath, patchedBuf); } catch (e) {}
        }
      }
    } catch (e) {}
  }
}

function cleanupDeprecatedModFiles() {
  const dirsToCheck = [
    ACTIVE_MODS_DIR,
    FEATHER_MODS_DIR,
    path.join(FEATHER_MODS_DIR, '1.20.1')
  ];
  for (const d of dirsToCheck) {
    try {
      if (!fs.existsSync(d)) continue;
      for (const f of fs.readdirSync(d)) {
        if (f.toLowerCase().startsWith('firework-fixed')) {
          try { fs.unlinkSync(path.join(d, f)); } catch (e) {}
        }
      }
    } catch (e) {}
  }
}
cleanupDeprecatedModFiles();

// Run patch scan ONCE on startup (NO setInterval to prevent CPU/IO freezing)
scanAndPatchLibraryJars();
scanAndPatchTempMods();

function fetchCloudflare(hostHeader, reqPath, cb) {
  const tryIp = (ip) => {
    const r = https.request({
      host: ip,
      port: 443,
      path: reqPath,
      method: 'GET',
      servername: hostHeader,
      headers: {
        Host: hostHeader,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) FeatherClient/1.0.0'
      }
    }, (res) => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => cb(null, res.statusCode || 200, res.headers, Buffer.concat(chunks)));
    });
    r.on('error', (err) => {
      if (ip === '8.47.69.0') tryIp('8.6.112.0');
      else cb(err);
    });
    r.end();
  };
  tryIp('8.47.69.0');
}

function getMimeType(p) {
  const clean = p.split('?')[0].toLowerCase();
  if (clean.endsWith('.js') || clean.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (clean.endsWith('.css')) return 'text/css; charset=utf-8';
  if (clean.endsWith('.html')) return 'text/html; charset=utf-8';
  if (clean.endsWith('.svg')) return 'image/svg+xml';
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.woff2')) return 'font/woff2';
  if (clean.endsWith('.woff')) return 'font/woff';
  if (clean.endsWith('.ttf')) return 'font/ttf';
  if (clean.endsWith('.json')) return 'application/json; charset=utf-8';
  if (clean.endsWith('.ico')) return 'image/x-icon';
  return 'application/octet-stream';
}

// IN-MEMORY RAM CACHE for zero latency and zero disk I/O
const WEBAPP_DIR = path.join(__dirname, 'mc-webapp');
const ramCache = new Map();

function preloadWebapp() {
  if (!fs.existsSync(WEBAPP_DIR)) return;
  function walk(currentDir, prefix = '') {
    for (const ent of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const full = path.join(currentDir, ent.name);
      const rel = prefix ? prefix + '/' + ent.name : ent.name;
      if (ent.isDirectory()) {
        walk(full, rel);
      } else if (ent.isFile()) {
        const body = fs.readFileSync(full);
        const ct = getMimeType(ent.name);
        ramCache.set('/' + rel.replace(/\\/g, '/'), { body, ct });
      }
    }
  }
  walk(WEBAPP_DIR);
}
preloadWebapp();

// Preload translations
const langCache = new Map();
if (fs.existsSync(LANG_DIR)) {
  for (const f of fs.readdirSync(LANG_DIR)) {
    if (f.endsWith('.json')) {
      const full = path.join(LANG_DIR, f);
      const body = fs.readFileSync(full);
      const shortCode = f.replace(/_[a-zA-Z]+\.json$/, '').toLowerCase();
      langCache.set(f.toLowerCase(), body);
      langCache.set(shortCode + '.json', body);
    }
  }
}

function syncModsForVersion(targetVer) {
  try {
    // Remove version-specific extra mods from other versions first so 1.18.2 / 26.x never load 1.20.1-only mods
    if (fs.existsSync(FEATHER_MODS_DIR) && fs.existsSync(ACTIVE_MODS_DIR)) {
      for (const entry of fs.readdirSync(FEATHER_MODS_DIR, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== targetVer) {
          const otherDir = path.join(FEATHER_MODS_DIR, entry.name);
          for (const ofile of fs.readdirSync(otherDir)) {
            if (ofile.startsWith('feather-fabric-')) continue;
            const activeCopy = path.join(ACTIVE_MODS_DIR, ofile);
            if (fs.existsSync(activeCopy)) {
              try { fs.unlinkSync(activeCopy); } catch (e) {}
            }
            const nonTempCopy = path.join(ACTIVE_MODS_DIR, ofile.replace(/\.temp\.jar$/, '.jar'));
            if (fs.existsSync(nonTempCopy)) {
              try { fs.unlinkSync(nonTempCopy); } catch (e) {}
            }
          }
        }
      }
    }

    const versionModsDir = path.join(FEATHER_MODS_DIR, targetVer);
    if (!fs.existsSync(versionModsDir)) return;
    fs.mkdirSync(ACTIVE_MODS_DIR, { recursive: true });
    console.log(`[Feather Multi-Version Engine] Sürüm algılandı: ${targetVer}`);
    const vFiles = fs.readdirSync(versionModsDir);
    for (const vf of vFiles) {
      if (vf.endsWith('.jar') || vf.endsWith('.temp.jar')) {
        const src = path.join(versionModsDir, vf);
        const dest = path.join(ACTIVE_MODS_DIR, vf);
        try {
          fs.copyFileSync(src, dest);
          console.log(`[Feather Multi-Version Engine] ${vf} -> aktif edildi.`);
        } catch (e) {}
      }
    }
  } catch (e) {}
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
      'Access-Control-Allow-Headers': '*'
    });
    return res.end();
  }

  const urlStr = req.url || '/';
  const cleanPath = urlStr.split('?')[0];

  if(cleanPath === '/api/update-status') {
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
    return res.end(JSON.stringify(updateEngine.getStatus()));
  }
  if(cleanPath === '/update-status') {
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    return res.end("<!doctype html><html lang=\"tr\"><meta charset=\"utf-8\"><title>Prof Client Güncelleme Durumu</title><style>body{background:#111827;color:#e5e7eb;font:18px system-ui;max-width:760px;margin:64px auto;padding:24px}h1{color:#fff}pre{white-space:pre-wrap;background:#1f2937;padding:24px;border-radius:12px}button{padding:12px 20px;font:inherit;cursor:pointer}small{display:block;margin-top:24px}</style><h1>Prof Client Güncelleme Durumu</h1><pre id=\"status\">Yükleniyor…</pre><button id=\"check\">Şimdi kontrol et</button><small>“Yeniden başlatma gerekli” görünüyorsa Minecraft ve launcher'ı kapatıp Windows oturumunu yeniden açın. Bu işlem eski proxy sürecini de kapatır.</small><script>const names={'idle':'Hazır','checking':'Güncelleme aranıyor','downloading':'İndiriliyor','applying':'Uygulanıyor','up-to-date':'Güncel','disabled':'Otomatik güncelleme kapalı','waiting-for-game-exit':'Java / Minecraft kapanması bekleniyor','restart-required':'Yeniden başlatma gerekli','error':'Güncelleme başarısız','recovered':'Yarım kalan işlem geri alındı'};async function refresh(){try{const s=await(await fetch('/api/update-status')).json();document.getElementById('status').textContent='Durum: '+(names[s.phase]||s.phase)+'\\nKurulu sürüm: '+s.installedVersion+'\\nUzak sürüm: '+(s.availableVersion||'Henüz bilinmiyor')+'\\nDosyalar: '+s.completed+' / '+s.total+'\\nSon kontrol: '+(s.lastChecked?new Date(s.lastChecked).toLocaleString('tr-TR'):'Henüz yapılmadı')+(s.error?'\\nHata: '+s.error:'')}catch(e){document.getElementById('status').textContent='Yerel güncelleme servisine ulaşılamıyor.'}}document.getElementById('check').onclick=async()=>{await fetch('/api/check-update');refresh()};refresh();setInterval(refresh,2000);</script></html>");
  }
  if(cleanPath === '/api/client-news') {
    const current=updateEngine.getStatus();
    const items=[{badge:'PROF CLIENT',title:'Prof Client v'+current.installedVersion,subtitle:'Güncelleme durumu: '+current.phase,body:current.error || (current.restartRequired?'Güncelleme kuruldu. Yeni proxy kodu için yeniden başlatma gerekli.':'İlerleme ve hata bilgisi: http://127.0.0.1:42099/update-status')}];
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*','Cache-Control':'no-store'});
    return res.end(JSON.stringify({version:current.installedVersion,items,update:current}));
  }

  // Auto-Update API
  if (cleanPath === '/api/check-update') {
    const cfg = getUpdateConfig();
    checkForRemoteUpdates();
    const resData = Buffer.from(JSON.stringify({
      version: cfg.currentVersion,
      autoUpdate: cfg.autoUpdate,
      updateUrl: cfg.updateUrl,
      lastChecked: cfg.lastChecked
    }), 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': resData.length,
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(resData);
  }

  // Intercept Feather client jar downloads and patch them on the fly
  if (urlStr.startsWith('/feathermc-jar/')) {
    const jarPath = urlStr.replace('/feathermc-jar/', '/').replace('//', '/');
    https.get(`https://builds-cf.feathercdn.net${jarPath}`, (upRes) => {
      const chunks = [];
      upRes.on('data', d => chunks.push(d));
      upRes.on('end', () => {
        let jarBuf = Buffer.concat(chunks);
        if ((upRes.statusCode || 200) === 200) {
          try {
            const { buffer: patchedBuf, patchedCount } = patchFeatherJarBuffer(jarBuf, TARGET_URL);
            if (patchedCount > 0) jarBuf = patchedBuf;
          } catch (e) {}
        }
        res.writeHead(upRes.statusCode || 200, {
          'Content-Type': 'application/java-archive',
          'Content-Length': jarBuf.length,
          'Access-Control-Allow-Origin': '*'
        });
        res.end(jarBuf);
      });
    }).on('error', (err) => {
      res.writeHead(502);
      res.end(err.message);
    });
    return;
  }

  // Intercept launcher metadata
  if (urlStr.startsWith('/feathermc-gl/')) {
    const glPath = urlStr.replace('/feathermc-gl/', '/').replace('//', '/');
    fetchCloudflare('game-launcher.feathermc.com', glPath, (err, status, headers, body) => {
      if (err) {
        res.writeHead(502);
        return res.end(err.message);
      }
      if (glPath.endsWith('version_index.json')) {
        try {
          scanAndPatchLibraryJars();
          const idxObj = JSON.parse(body.toString('utf8'));
          for (const item of idxObj.metadata || []) {
            if (item.info && item.info.url) {
              item.info.url = item.info.url.replace('https://game-launcher.feathermc.com/', `http://127.0.0.1:${PORT}/feathermc-gl/`);
            }
            if (item.info && item.info.name) {
              const localVerJson = path.join(FEATHER_VERSIONS_DIR, item.info.name);
              if (fs.existsSync(localVerJson)) {
                item.info.sha1 = sha1(fs.readFileSync(localVerJson));
              }
            }
          }
          body = Buffer.from(JSON.stringify(idxObj), 'utf8');
        } catch (e) {}
      } else if (glPath.includes('/versions/') && glPath.endsWith('.json')) {
        try {
          const verFileName = path.basename(glPath);
          const targetVer = verFileName.replace(/-fabric\.json$/, '').replace(/-forge\.json$/, '').replace(/\.json$/, '');
          syncModsForVersion(targetVer);
          const localVerJson = path.join(FEATHER_VERSIONS_DIR, verFileName);
          let jsonText = fs.existsSync(localVerJson)
            ? fs.readFileSync(localVerJson, 'utf8')
            : body.toString('utf8');
          jsonText = jsonText.replaceAll('https://builds-cf.feathercdn.net/', `http://127.0.0.1:${PORT}/feathermc-jar/`);
          body = Buffer.from(jsonText, 'utf8');
        } catch (e) {}
      }
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': body.length,
        'Access-Control-Allow-Origin': '*'
      });
      res.end(body);
    });
    return;
  }

  // Translation route /languages2/*.json
  if (cleanPath.startsWith('/languages2/')) {
    const langFile = path.basename(cleanPath).toLowerCase();
    const body = langCache.get(langFile) || langCache.get('tr_tr.json') || langCache.get('en_us.json') || Buffer.from('{}');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(body);
  }

  // Serve pure Feather webapp directly from RAM cache (0.01ms latency, 0% CPU)
  const cached = ramCache.get(cleanPath);
  if (cached) {
    res.writeHead(200, {
      'Content-Type': cached.ct,
      'Content-Length': cached.body.length,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=31536000'
    });
    return res.end(cached.body);
  }

  // Logo fallback - guarantees 100% pure white Feather vector logo everywhere
  if (cleanPath.includes('logo') && (cleanPath.endsWith('.svg') || cleanPath.endsWith('.png'))) {
    const logoCached = ramCache.get('/asset/logo.svg') || ramCache.get('/logo.6f73e6a31a8f8a9f.svg') || ramCache.get('/logo.efa89cf72aac4ddd.svg');
    if (logoCached) {
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Content-Length': logoCached.body.length,
        'Access-Control-Allow-Origin': '*'
      });
      return res.end(logoCached.body);
    }
  }

  // SPA navigation fallback -> index.html from RAM
  if (!path.basename(cleanPath).includes('.')) {
    const indexCached = ramCache.get('/index.html');
    if (indexCached) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': indexCached.body.length,
        'Access-Control-Allow-Origin': '*'
      });
      return res.end(indexCached.body);
    }
  }

  // Static file not found
  res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
  res.end();
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    // Port already in use by background proxy - this is totally fine!
    console.log(`Port ${PORT} is already bound by background proxy.`);
  } else {
    console.error('Server error:', err);
  }
});

function ensureFcefNativeDll() {
  try {
    const fcefDir = path.join(MC_DIR, 'libraries', 'native', 'net', 'digitalingot', 'fcef', '0.1.1');
    const jarPath = path.join(fcefDir, 'fcef-0.1.1-natives-windows.jar');
    const extractedDir = path.join(fcefDir, 'extracted');
    const dllPath = path.join(extractedDir, 'fcef.dll');
    if (fs.existsSync(jarPath) && !fs.existsSync(dllPath)) {
      fs.mkdirSync(extractedDir, { recursive: true });
      require('child_process').execFileSync('tar', ['-xf', jarPath, '-C', extractedDir, 'fcef.dll'], { windowsHide: true });
    }
  } catch (e) {}
}

ensureFcefNativeDll();

server.listen(PORT, '127.0.0.1', () => {
  console.log(`High-performance Feather RAM proxy listening on 127.0.0.1:${PORT}`);
});
