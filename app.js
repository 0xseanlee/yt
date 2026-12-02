(()=>{
"use strict";
const $=id=>document.getElementById(id);
const C=window.DWN_CONFIG||{}, admin=document.body.dataset.admin==="true";
const api=(C.API_BASE||"").replace(/\/$/,"");
let token="",me=null,jobTimer=null;
const error=(v)=>{const x=$("authError");if(x)x.textContent=v||""};
function show(section){
  for(const id of ["auth","pending","download","adminArea"]){
    const x=$(id);if(x)x.hidden=id!==section;
  }
}
function signout(){token="";me=null;if(jobTimer)clearTimeout(jobTimer);google.accounts.id.disableAutoSelect();show("auth");error("")}
async function call(path,options={}){
  const headers={"Content-Type":"application/json",...options.headers};
  if(token)headers.Authorization="Bearer "+token;
  const r=await fetch(api+path,{...options,headers,mode:"cors",cache:"no-store"});
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw Error(data.error||"API error "+r.status);
  return data;
}
async function login(response){
  try{
    error("");
    const data=await call("/auth/google",{method:"POST",body:JSON.stringify({credential:response.credential})});
    if(!data.token)throw Error("後端未建立登入工作階段");
    token=data.token;me=data;
    if(admin){
      if(data.role!=="admin"){show("pending");return}
      show("adminArea");await loadUsers();return;
    }
    if(data.role==="admin"||data.status==="approved"){
      show("download");
    }else{
      show("pending");
      const x=$("pendingEmail");if(x)x.textContent=data.email||"";
    }
  }catch(e){token="";show("auth");error(e.message)}
}
function startGoogle(){
  if(!C.GOOGLE_CLIENT_ID||!api){
    error("網站尚未完成 Google 登入及下載伺服器設定。");
    return;
  }
  if(!window.google?.accounts?.id){
    error("Google 登入載入失敗，請重新整理網頁。");return;
  }
  google.accounts.id.initialize({client_id:C.GOOGLE_CLIENT_ID,callback:login,ux_mode:"popup"});
  google.accounts.id.renderButton($("google"),{
    theme:"outline",size:"large",shape:"rectangular",text:"signin_with",width:290
  });
}
function videoId(input){
  try{
    const u=new URL(input.trim());
    let id="";
    if(u.hostname==="youtu.be")id=u.pathname.split("/")[1];
    else if(["youtube.com","www.youtube.com","m.youtube.com"].includes(u.hostname))
      id=u.searchParams.get("v")||
        (/^\/(shorts|live|embed)\/([\w-]{11})/.exec(u.pathname)||[])[2];
    return /^[\w-]{11}$/.test(id||"")?id:null;
  }catch{return null}
}
function updateKind(){
  const kind=$("kind")?.value||"video",fmt=$("format");
  if(!fmt)return;
  const choices=kind==="audio"
    ?[["mp3","MP3 · 通用音訊"],["m4a","M4A · Apple"],["opus","Opus"],["flac","FLAC"],["wav","WAV"]]
    :[["mp4","MP4 · 通用影片"],["mkv","MKV · 原始品質"],["webm","WebM"]];
  const old=fmt.value;
  fmt.replaceChildren(...choices.map(([v,t])=>new Option(t,v)));
  fmt.value=choices.some(x=>x[0]===old)?old:choices[0][0];
  $("qualityOption").hidden=kind==="audio";
  $("formatHint").textContent=kind==="audio"
    ?"即使原始網址是影片，也只下載其中的聲音；MP3 會轉碼。"
    :"下載畫面與聲音；MP4 適合手機，MKV 可保留原始格式。";
}
function preview(){
  const id=videoId($("url").value),box=$("preview"),img=$("thumb");
  if(!id){box.hidden=true;return}
  box.hidden=false;
  let fallback=false;
  img.onload=()=>{
    if(img.naturalWidth<200&&!fallback){
      fallback=true;img.src="https://i.ytimg.com/vi/"+id+"/hqdefault.jpg";
    }else if(img.naturalWidth<200)box.hidden=true;
  };
  img.onerror=()=>{
    if(!fallback){fallback=true;img.src="https://i.ytimg.com/vi/"+id+"/hqdefault.jpg"}
    else box.hidden=true;
  };
  img.src="https://i.ytimg.com/vi/"+id+"/maxresdefault.jpg";
  $("videoTitle").textContent="";
}
function progress(s){
  $("progressBox").hidden=false;
  $("phase").textContent=s.phase||"準備中";
  $("percent").textContent=Number.isFinite(s.percent)?s.percent.toFixed(1)+"%":"--%";
  if(Number.isFinite(s.percent))$("progress").value=s.percent;
  else $("progress").removeAttribute("value");
  $("speed").textContent=[s.speed,s.eta?"剩餘 "+s.eta:""].filter(Boolean).join(" · ");
}
async function poll(id){
  try{
    const s=await call("/jobs/"+encodeURIComponent(id));
    progress(s);
    if(s.error)throw Error(s.error);
    if(s.ready){
      $("progress").value=100;$("percent").textContent="100%";
      $("phase").textContent="下載完成";
      const b=document.createElement("button");
      b.textContent="下載檔案（"+(s.ttl||300)+" 秒內有效）";
      b.className="ghost";
      b.onclick=async()=>{
        try{
          const t=await call("/jobs/"+encodeURIComponent(id)+"/file-ticket",{method:"POST"});
          if(!t.url)throw Error("找不到檔案連結");
          location.href=t.url;
        }catch(e){$("result").textContent=e.message}
      };
      $("result").replaceChildren(b);
      $("start").disabled=false;return;
    }
    jobTimer=setTimeout(()=>poll(id),1000);
  }catch(e){
    $("result").textContent=e.message;$("start").disabled=false;
  }
}
async function download(){
  $("result").textContent="";
  const url=$("url").value.trim();
  if(!videoId(url)){$("result").textContent="請輸入有效的 YouTube 影片網址";return}
  $("start").disabled=true;
  progress({phase:"建立任務"});
  try{
    const job=await call("/download",{method:"POST",body:JSON.stringify({
      url,format:$("format").value,quality:$("quality").value
    })});
    if(!job.id)throw Error("下載任務建立失敗");
    poll(job.id);
  }catch(e){$("result").textContent=e.message;$("start").disabled=false}
}
async function loadUsers(){
  const data=await call("/admin/users");
  const root=$("users");root.replaceChildren();
  const users=Array.isArray(data)?data:data.users||[];
  if(!users.length){root.textContent="目前沒有待審核使用者。";return}
  for(const u of users){
    const item=document.createElement("div");item.className="user";
    const info=document.createElement("div"),name=document.createElement("div"),
          status=document.createElement("small"),action=document.createElement("button");
    name.textContent=u.email||"未提供電子郵件";
    status.textContent=u.status||"pending";
    info.append(name,status);
    action.textContent=u.status==="approved"?"撤銷權限":"核准下載";
    action.disabled=u.role==="admin";
    action.onclick=async()=>{
      action.disabled=true;
      try{
        await call("/admin/users/"+encodeURIComponent(u.sub),{
          method:"POST",
          body:JSON.stringify({status:u.status==="approved"?"denied":"approved"})
        });
        await loadUsers();
      }catch(e){alert(e.message);action.disabled=false}
    };
    item.append(info,action);root.append(item);
  }
}
function boot(){
  show("auth");startGoogle();
  if($("url")){$("url").addEventListener("input",preview);
    $("url").value=new URLSearchParams(location.search).get("url")||"";preview()}
  if($("kind")){$("kind").onchange=updateKind;updateKind()}
  if($("start"))$("start").onclick=download;
  for(const id of ["logout","logoutPending"])if($(id))$(id).onclick=signout;
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot);
else boot();
})();