'use strict';
function installRefresh(document,options){
 let button=document.getElementById('refresh-bridge');
 if(!button){button=document.createElement('button');button.id='refresh-bridge';button.textContent='↻ Refresh';button.title='Reload SK after updating its files';button.setAttribute('aria-label','Refresh SK');button.style.cssText='float:right;padding:6px 10px;background:#353535;color:#eee;border:1px solid #777;border-radius:4px;cursor:pointer';document.body.insertBefore(button,document.body.firstChild);}
 button.onclick=async()=>{const status=document.getElementById('status');if(options.locked()){status.textContent='An editing operation is active. Refresh after it finishes.';return;}button.disabled=true;status.textContent='Refreshing…';try{await options.stop();options.reload();}catch(e){status.textContent='Refresh failed: '+e.message;button.disabled=false;}};
 return button;
}
module.exports={installRefresh};
