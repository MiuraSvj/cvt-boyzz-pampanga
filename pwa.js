(function(){
  var deferredPrompt=null;
  var ios=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  function installed(){return window.matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;}
  function showInstructions(){
    var title='Install CVT Boyzz',body=ios?'In Chrome on your iPhone, tap the Share icon beside the address bar, choose “Add to Home Screen,” then tap “Add.”':'In Chrome, open the ⋮ menu and choose “Install app” or “Add to Home screen.”';
    var backdrop=document.getElementById('modalBackdrop'),content=document.getElementById('modalContent');
    if(backdrop&&content){content.innerHTML='<h2>'+title+'</h2><p class="sub">'+body+'</p><p class="form-note">This adds CVT Boyzz to your home screen for an app-like experience.</p><button class="btn btn-red" id="installHelpClose">Got it</button>';backdrop.classList.add('open');document.getElementById('installHelpClose').onclick=function(){backdrop.classList.remove('open');};}
    else window.alert(body);
  }
  function setupButton(){
    var button=document.getElementById('installAppBtn');if(!button)return;
    button.hidden=installed();
    button.addEventListener('click',async function(){
      if(deferredPrompt){deferredPrompt.prompt();var choice=await deferredPrompt.userChoice;deferredPrompt=null;if(choice&&choice.outcome==='accepted')button.hidden=true;return;}
      showInstructions();
    });
  }
  window.addEventListener('beforeinstallprompt',function(event){event.preventDefault();deferredPrompt=event;});
  window.addEventListener('appinstalled',function(){var button=document.getElementById('installAppBtn');if(button)button.hidden=true;deferredPrompt=null;});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setupButton);else setupButton();
  if('serviceWorker' in navigator){window.addEventListener('load',function(){navigator.serviceWorker.register('/service-worker.js').catch(function(error){console.warn('CVT app offline cache could not start.',error);});});}
})();