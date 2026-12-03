(()=>{
"use strict";
const $=id=>document.getElementById(id), C=window.DWN_CONFIG||{};
const api=(C.API_BASE||"").replace(/\/$/,""),admin=document.body.dataset.admin==="true";
let token="",timer=null,activeJob=null,runVersion=0;
const videoFormats=["mp4","mkv","mov","webm","avi","ts","m4v","flv","wmv","3gp"];
const audioFormats=["mp3","m4a","opus","flac","wav","aac","ogg","aiff"];
const $text=(id,value)=>{const e=$(id);if(e)e.textContent=value};
function show(id){for(const n of ["auth","download","adminArea"])if($(n))$(n).hidden=n!==id}
function error(msg){$text("authError",msg)}
function logout(){runVersion++;activeJob=null;closeDone();token="";if(timer)clearTimeout(timer);timer=null;google.accounts.id.disableAutoSelect();show("auth");error("")}
async function call(path,opts={}){
 const headers={"Content-Type":"application/json",...opts.headers};
 if(token)headers.Authorization="Bearer "+token;
 const r=await fetch(api+path,{...opts,headers,cache:"no-store",mode:"cors"});
 const d=await r.json().catch(()=>({}));
 if(!r.ok)throw Error(d.error||"HTTP "+r.status);
 return d;
}
async function login(res){
 try{
  error("");
  const d=await call("/auth/google",{method:"POST",body:JSON.stringify({credential:res.credential})});
  if(!d.token)throw Error("登入未建立工作階段");
  if(admin && d.role!=="admin")throw Error("沒有管理權限");
  token=d.token;$text("identity",d.email||"");
  show(admin?"adminArea":"download");
  if(admin)await refresh();
 }catch(e){token="";show("auth");error(e.message)}
}
function googleBoot(){
 if(!api||!C.GOOGLE_CLIENT_ID){error("網站設定不完整");return}
 if(!window.google?.accounts?.id){error("Google 登入元件未載入，請重新整理");return}
 google.accounts.id.initialize({client_id:C.GOOGLE_CLIENT_ID,callback:login,ux_mode:"popup"});
 google.accounts.id.renderButton($("google"),{theme:"outline",size:"large",width:270});
}
function videoId(raw){
 try{
  const u=new URL(raw.trim());if(u.protocol!=="https:")return null;
  let id="";
  if(u.hostname==="youtu.be")id=u.pathname.slice(1);
  else if(["youtube.com","www.youtube.com","m.youtube.com"].includes(u.hostname)){
   id=u.pathname==="/watch"?u.searchParams.get("v")||"":(/^\/(shorts|live)\/([\w-]{11})$/.exec(u.pathname)||[])[2]||"";
  }return /^[\w-]{11}$/.test(id)?id:null
 }catch{return null}
}
function preview(){
 const id=videoId($("url").value), box=$("preview"), img=$("thumb");
 if(!id){box.hidden=true;img.removeAttribute("src");return}
 box.hidden=false;
 img.onload=()=>{if(img.naturalWidth<200&&img.dataset.fallback!=="1"){img.dataset.fallback="1";img.src="https://i.ytimg.com/vi/"+id+"/hqdefault.jpg"}};
 img.onerror=()=>{if(img.dataset.fallback!=="1"){img.dataset.fallback="1";img.src="https://i.ytimg.com/vi/"+id+"/hqdefault.jpg"}else box.hidden=true};
 img.dataset.fallback="0";img.src="https://i.ytimg.com/vi/"+id+"/maxresdefault.jpg";
}
function changeFormat(){
 const video=$("kind").value==="video",f=$("format"),old=f.value;
 const opts=(video?videoFormats:audioFormats).map(v=>new Option(v.toUpperCase(),v));
 f.replaceChildren(...opts);
 f.value=[...f.options].some(o=>o.value===old)?old:video?"mp4":"mp3";
 $("qualityOption").hidden=!video;
}
function closeDone(){
 const modal=$("doneModal");if(modal?.open)modal.close();
}
function openDone(){
 const modal=$("doneModal");
 if(!modal.open)modal.showModal();
 $("saveFile").focus({preventScroll:true});
}
function progress(d){
 $("progressBox").hidden=false;
 $text("phase",d.phase||"準備中");
 $text("percent",Number.isFinite(d.percent)?d.percent.toFixed(1)+"%":"--%");
 if(Number.isFinite(d.percent))$("progress").value=d.percent;
 else $("progress").removeAttribute("value");
 $text("speed",[d.speed,d.eta].filter(Boolean).join(" · "));
 const ring=$("progressRing");
 ring.classList.toggle("indeterminate",!Number.isFinite(d.percent));
 ring.style.setProperty("--p",Math.max(0,Math.min(100,Number.isFinite(d.percent)?d.percent:0))+"%");
 $text("ringText",Number.isFinite(d.percent)?Math.round(d.percent)+"%":"…");
}
async function poll(id,version){
 try{
  const s=await call("/jobs/"+encodeURIComponent(id));
  if(version!==runVersion||!token)return;
  progress(s);
  if(s.error)throw Error(s.error);
  if(s.phase==="cancelled")throw Error("任務已取消");
  if(s.ready){
   $("progress").value=100;$text("percent","100%");
   $("done").hidden=false;
   $("progressRing").classList.remove("indeterminate");
   $("progressRing").style.setProperty("--p","100%");
   $text("ringText","100%");
   const img=$("doneThumb"),job=activeJob;
   img.hidden=!job?.videoId;
   if(job?.videoId){
    img.onerror=()=>{img.hidden=true};
    img.src="https://i.ytimg.com/vi/"+job.videoId+"/hqdefault.jpg";
   }
   $text("doneFormat",job?.format?.toUpperCase()||"");
   $("reopenDone").hidden=false;
   $text("doneName",s.name||"檔案已準備完成");
   $text("doneHint","請點下方按鈕儲存檔案，完成後保留五分鐘。");
   const b=$("saveFile");b.disabled=false;b.textContent="下載檔案";
   b.onclick=async()=>{
    b.disabled=true;b.textContent="取得下載連結…";
    try{
     const d=await call("/jobs/"+encodeURIComponent(id)+"/file-ticket",{method:"POST"});
     if(!d.url)throw Error("下載連結不存在");
     location.assign(d.url);
     $text("doneHint","已送出下載請求，如未開始請再點一次。");
    }catch(e){$text("doneHint",e.message)}
    finally{b.disabled=false;b.textContent="下載檔案"}
   };
   $("start").disabled=false;$("start").textContent="建立新任務";
   openDone();
   return;
  }
  timer=setTimeout(()=>poll(id,version),1000);
 }catch(e){if(version!==runVersion)return;$text("result",e.message);$("start").disabled=false;$("start").textContent="開始下載";$("progressRing").classList.remove("indeterminate")}
}
async function download(){
 $text("result","");
 const url=$("url").value.trim();
 if(!videoId(url)){$text("result","請輸入有效的 YouTube 網址");return}
 const version=++runVersion;
 activeJob={videoId:videoId(url),format:$("format").value};
 closeDone();$("reopenDone").hidden=true;$("done").hidden=true;$("start").textContent="處理中…";$("start").disabled=true;progress({phase:"建立任務"});
 try{
  const d=await call("/download",{method:"POST",body:JSON.stringify({
   url,format:$("format").value,quality:$("quality").value
  })});
  if(version!==runVersion||!token)return;
  if(!d.id)throw Error("任務未建立");poll(d.id,version);
 }catch(e){$text("result",e.message);$("start").disabled=false;$("start").textContent="開始下載"}
}
function node(tag,text,cls){
 const e=document.createElement(tag);e.textContent=text;if(cls)e.className=cls;return e
}
async function refresh(){
 if(!admin||!token)return;
 try{
  const d=await call("/admin/access");
  const arr=Array.isArray(d)?d:(d.users||d.access||d.allowlist||[]);
  const root=$("users");root.replaceChildren();
  if(!arr.length)root.textContent="尚無授權帳號";
  for(const u of arr){
   const email=typeof u==="string"?u:u.email;
   if(!email)continue;
   const line=node("div","","user");
   line.append(node("span",email));
   const btn=node("button","撤銷");
   btn.onclick=async()=>{try{
    await call("/admin/access",{method:"POST",body:JSON.stringify({email,action:"revoke"})});
    await refresh();
   }catch(e){$text("adminStatus",e.message)}};
   line.append(btn);root.append(line);
  }
  $text("adminStatus","");
 }catch(e){$text("adminStatus",e.message)}
}
async function grant(){
 const email=$("grantEmail").value.trim();
 if(!email)return;
 try{await call("/admin/access",{method:"POST",body:JSON.stringify({email,action:"grant"})});
  $("grantEmail").value="";await refresh();
 }catch(e){$text("adminStatus",e.message)}
}
function boot(){
 show("auth");googleBoot();
 if($("kind")){$("kind").onchange=changeFormat;changeFormat()}
 if($("start")){
  $("start").onclick=download;
  $("closeDone").onclick=closeDone;
  $("reopenDone").onclick=openDone;
 }
 if($("grant"))$("grant").onclick=grant;
 if($("refresh"))$("refresh").onclick=refresh;
 if($("url")){$("url").value=new URLSearchParams(location.search).get("url")||"";$("url").addEventListener("input",preview);preview()}
 for(const id of ["logout","logoutAdmin"])if($(id))$(id).onclick=logout;
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot);
else boot();
})();