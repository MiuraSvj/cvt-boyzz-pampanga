/* Supabase-powered shared mode. Leave config blank to use the local demo. */
(async function () {
  var cfg = window.CVT_SUPABASE_CONFIG || {};
  if (!cfg.url || !cfg.publishableKey) return;
  if (!window.supabase || !window.supabase.createClient) { console.error('Supabase JS failed to load'); return; }
  var db = window.supabase.createClient(cfg.url, cfg.publishableKey);
  var $ = function(id){ return document.getElementById(id); };
  var esc = function(v){ return String(v == null ? '' : v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); };
  var session=null, profile=null, events=[], bikes=[], memberProfiles=[], rsvps=new Set(), attendance=new Set(), attendanceCounts=Object.create(null);
  var intercomChannel=null,intercomStream=null,intercomPeerId=null,intercomPeers=Object.create(null),intercomMembers=Object.create(null),intercomPendingSignals=[];
  var backdrop=$('modalBackdrop'), modalContent=$('modalContent'),memberScanStream=null,memberScanActive=false;
  function stopMemberScan(){memberScanActive=false;if(memberScanStream){memberScanStream.getTracks().forEach(function(track){track.stop();});memberScanStream=null;}}
  function close(){stopMemberScan();backdrop.classList.remove('open');}
  function open(html){modalContent.innerHTML=html;backdrop.classList.remove('dialog-animate');backdrop.classList.add('open');void backdrop.offsetWidth;backdrop.classList.add('dialog-animate');}
  function note(msg){var n=$('notice');n.textContent=msg;n.classList.add('show');setTimeout(function(){n.classList.remove('show');},2800);}
  function fail(err,msg){console.error(err);note(err && err.message ? err.message : (msg||'Something went wrong.'));}
  function me(){return session && session.user;}
  function admin(){return profile && profile.role==='admin' && (profile.account_status||'active')==='active';}
  function roleLabel(role){return role==='admin'?'Admin':role==='aspirant'?'Aspirant':'Member';}
  function controls(){
    var signed=!!me();
    $('loginBtn').classList.toggle('hidden',signed); $('joinBtn').classList.toggle('hidden',signed);
    $('profileBtn').classList.toggle('hidden',!signed); $('logoutBtn').classList.toggle('hidden',!signed);
    $('adminLink').classList.toggle('hidden',!admin());
    $('profileBtn').style.display=signed?'inline-flex':'none';
    $('adminLink').style.display=admin()?'inline-flex':'none';
    $('memberTambikeBtn').classList.toggle('hidden',!signed);
    $('accountPill').style.display=signed?'inline-block':'none';
    $('accountPill').textContent=signed?'RIDER · '+((profile&&profile.name||'Rider').split(' ')[0]):'';
    document.querySelectorAll('.admin-only').forEach(function(x){x.style.display=admin()?'inline-flex':'none';});
  }
  async function load(){
    var uid=me()&&me().id;
    if(uid){
      var own=await db.from('profiles').select('id,name,bike,bio,role,account_status').eq('id',uid).maybeSingle();
      if(own.error)throw own.error;
      profile=own.data||null;
      if(!profile||(profile.account_status||'active')!=='active'){
        session=null;
        await db.auth.signOut({scope:'local'});
        location.replace('index.html?account=inactive');
        return;
      }
      if($('memberQrImage')&&profile){
        var ownCode=await db.rpc('get_my_member_qr_token');
        if(ownCode.error){$('memberQrStatus').textContent='Run the member QR migration in Supabase to create your permanent pass.';}
        else if(ownCode.data){var qrValue='CVT-MEMBER:'+ownCode.data,qrImage='https://api.qrserver.com/v1/create-qr-code/?size=360x360&margin=12&data='+encodeURIComponent(qrValue);$('memberQrImage').src=qrImage;$('memberQrImage').hidden=false;$('memberQrOpen').href=qrImage;$('memberQrOpen').hidden=false;$('memberQrStatus').textContent='Open the image, then save it to your phone or print it before your next EB.';}
      }
    }else profile=null;
    var requests=await Promise.all([
      db.from('events').select('*').order('event_date',{ascending:true}),
      db.from('bikes').select('id,owner_id,model,note,image_path,featured,created_at').order('created_at',{ascending:false}),
      uid?db.from('event_rsvps').select('event_id').eq('user_id',uid):Promise.resolve({data:[]}),
      uid?db.from('eb_attendance').select('event_id').eq('user_id',uid):Promise.resolve({data:[]}),
      admin()?db.from('eb_attendance').select('user_id'):Promise.resolve({data:[]})
    ]);
    for(var i=0;i<requests.length;i++)if(requests[i]&&requests[i].error)throw requests[i].error;
    if(requests[1].error){
      if(String(requests[1].error.message||'').toLowerCase().indexOf('featured')<0)throw requests[1].error;
      requests[1]=await db.from('bikes').select('id,owner_id,model,note,image_path,created_at').order('created_at',{ascending:false});
      if(requests[1].error)throw requests[1].error;
    }
    events=requests[0].data||[];
    memberProfiles=[];
    if(admin()){
      var allProfiles=await db.from('profiles').select('id,name,bike,role,account_status,created_at').order('created_at',{ascending:true});
      if(allProfiles.error)throw allProfiles.error;
      memberProfiles=allProfiles.data||[];
    }
    rsvps=new Set((requests[2].data||[]).map(function(x){return x.event_id;}));
    attendance=new Set((requests[3].data||[]).map(function(x){return x.event_id;}));
    attendanceCounts=Object.create(null);
    (requests[4].data||[]).forEach(function(x){attendanceCounts[x.user_id]=(attendanceCounts[x.user_id]||0)+1;});
    var rows=requests[1].data||[], ids=Array.from(new Set(rows.map(function(x){return x.owner_id;}))), names={};
    if(ids.length){var m=await db.from('profiles').select('id,name').in('id',ids);if(m.error)throw m.error;names=Object.fromEntries(m.data.map(function(x){return [x.id,x.name];}));}
    bikes=rows.map(function(x){return Object.assign({},x,{featured:!!x.featured,owner_id:x.owner_id,owner:names[x.owner_id]||'Crew member',photo:x.image_path?db.storage.from('bike-photos').getPublicUrl(x.image_path).data.publicUrl:''});});
    render();
  }
  function card(e,isEb){
    var joined=rsvps.has(e.id),arrived=attendance.has(e.id),date=new Date(e.event_date+'T12:00:00').toLocaleDateString('en-PH',{month:'short',day:'numeric',year:'numeric'});
    var typeLabel=isEb?(e.meetup_type==='tambike'?'TAMBIKE · ':'EB · '):'';
    var h='<article class="event-card"><div class="event-date">'+typeLabel+esc(date)+'</div><h3>'+esc(e.title)+'</h3><p>'+esc(e.details)+'</p><div class="event-meta"><span>◷ '+esc(e.event_time)+'</span><span>⌖ '+esc(e.place)+'</span></div>';
    h+='<div class="event-actions"><button class="btn rsvp-btn '+(joined?'btn-red':'')+'" data-sbrsvp="'+esc(e.id)+'">'+(joined?'✓ Going':'＋ I’m going')+'</button><span class="rsvp-count">'+(e.rsvp_count||0)+' going'+(isEb?' · '+(e.checkin_count||0)+' arrived':'')+'</span>'+(admin()?'<button class="remove-event" data-sbremove="'+esc(e.id)+'">Remove</button>':'')+'</div>';
    if(isEb&&arrived)h+='<div class="form-note" style="margin-top:8px;color:#7ee0a1">✓ Checked in — have a great tambike!</div>';
    if(isEb&&admin())h+='<div class="event-actions member-scan-actions"><button class="btn btn-small" data-sbqr="'+esc(e.id)+'">▦ Check-in QR</button><button class="btn btn-small" data-sbscanmember="'+esc(e.id)+'">Scan member pass</button><button class="btn btn-small" data-sbroster="'+esc(e.id)+'">Attendance list</button></div>';
    return h+'</article>';
  }
  function recapCard(e){
    var date=new Date(e.event_date+'T12:00:00').toLocaleDateString('en-PH',{month:'short',day:'numeric',year:'numeric'});
    return '<article class="event-card"><div class="event-date">'+(e.meetup_type==='tambike'?'TAMBIKE · ':'EB · ')+esc(date)+'</div><h3>'+esc(e.title)+'</h3><p>'+esc(e.details||'Eyeball meetup / tambike. Come say hi to the crew.')+'</p><div class="event-meta"><span>◷ '+esc(e.event_time)+'</span><span>⌖ '+esc(e.place)+'</span></div><div class="event-actions"><span class="rsvp-count">'+(e.rsvp_count||0)+' joined · '+(e.checkin_count||0)+' checked in</span>'+(admin()?'<button class="btn btn-small" data-sbroster="'+esc(e.id)+'">Attendance list</button>':'')+'</div></article>';
  }
  function render(){
    controls();
    if(profile){$('profileName').textContent=profile.name||'Rider';$('profileBike').textContent=profile.bike||'No bike listed yet';$('profileBio').textContent=profile.bio||'';$('profileRole').textContent=roleLabel(profile.role);}
    renderAdminUsers();
    var rides=events.filter(function(e){return e.kind==='ride';}), ebs=events.filter(function(e){return e.kind==='eb';}),today=new Date(),todayKey=today.getFullYear()+'-'+String(today.getMonth()+1).padStart(2,'0')+'-'+String(today.getDate()).padStart(2,'0'),upcomingEbs=ebs.filter(function(e){return e.event_date>=todayKey;}),pastEbs=ebs.filter(function(e){return e.event_date<todayKey;}).sort(function(a,b){return b.event_date.localeCompare(a.event_date);});
    $('eventGrid').innerHTML=rides.length?rides.map(function(e){return card(e,false);}).join(''):'<div class="empty-state">No events posted yet. Check back soon for the next ride.</div>';
    $('ebGrid').innerHTML=upcomingEbs.length?upcomingEbs.map(function(e){return card(e,true);}).join(''):'<div class="empty-state">No upcoming EB meetup. Check the recap below for past meetups.</div>';
    if($('ebRecapGrid'))$('ebRecapGrid').innerHTML=pastEbs.length?pastEbs.map(recapCard).join(''):'<div class="empty-state">No past meetups in the recap yet. Completed EBs will show up here.</div>';
    renderBikes();
  }
  function renderAdminUsers(){
    var box=$('adminUsers');if(!admin()){box.innerHTML='<div class="empty-state">Admin access required.</div>';return;}
    box.innerHTML=memberProfiles.length?memberProfiles.map(function(p){var self=p.id===me().id,status=p.account_status||'active';return '<div class="admin-user-row"><div><strong>'+esc(p.name||'Rider')+'</strong><span class="admin-user-bike">'+esc(p.bike||'No bike listed')+'</span><span class="admin-user-bike">'+(attendanceCounts[p.id]||0)+' EB meetups attended</span></div><span class="role-chip">'+esc(roleLabel(p.role))+'</span><div class="admin-user-controls"><label class="form-note">Role <select data-role-user="'+esc(p.id)+'" '+(self?'disabled':'')+'><option value="aspirant" '+(p.role==='aspirant'?'selected':'')+'>Aspirant</option><option value="member" '+(p.role==='member'?'selected':'')+'>Member</option><option value="admin" '+(p.role==='admin'?'selected':'')+'>Admin</option></select></label><span class="status-chip status-'+esc(status)+'">'+esc(status==='active'?'Active':status==='disabled'?'Disabled':status==='banned'?'Banned':'Removed')+'</span></div><div class="admin-user-actions">'+(self?'<span class="form-note">Your account</span>':(status==='active'?'<button class="btn btn-small" data-account-action="disable" data-account-user="'+esc(p.id)+'">Disable</button><button class="btn btn-small" data-account-action="ban" data-account-user="'+esc(p.id)+'">Ban</button>':'<button class="btn btn-small btn-red" data-account-action="active" data-account-user="'+esc(p.id)+'">Restore</button>')+'<button class="btn btn-small remove-account" data-account-action="remove" data-account-user="'+esc(p.id)+'" data-account-name="'+esc(p.name||'Rider')+'">Remove</button>')+'</div></div>';}).join(''):'<div class="empty-state">No member accounts found.</div>';
  }
  function protectRoute(){
    var route=document.body.dataset.page;
    if(route==='profile'&&!me()){location.replace('index.html?signin=1');return false;}
    if(route==='admin'&&!me()){location.replace('index.html?signin=1');return false;}
    if(route==='intercom'&&!me()){location.replace('index.html?signin=1');return false;}
    if(route==='admin'&&!admin()){location.replace('profile.html?denied=admin');return false;}
    document.body.classList.add('route-ready');return true;
  }
  function bikeCard(b,allowRemove,allowEdit){
    return '<article class="bike-card"><div class="bike-image">'+(b.photo?'<img src="'+esc(b.photo)+'" alt="'+esc(b.model)+'">':'<span class="bike-placeholder">🏍</span>')+'</div><div class="bike-info"><strong>'+esc(b.model)+'</strong><span>'+esc(b.owner)+(b.note?' · '+esc(b.note):'')+'</span>'+(b.featured?'<span class="featured-tag">★ Crew featured</span>':'')+(allowEdit?'<button class="btn bike-feature-btn" data-edit-bike="'+esc(b.id)+'">Edit bike / photo</button>':'')+(admin()?'<button class="btn bike-feature-btn '+(b.featured?'btn-red':'')+'" data-feature-bike="'+esc(b.id)+'">'+(b.featured?'★ Remove feature':'☆ Feature bike')+'</button>':'')+(admin()&&allowRemove?'<button class="btn bike-remove-btn" data-remove-bike="'+esc(b.id)+'" style="margin:10px 0 0 6px;padding:6px 9px;font-size:10px;border-color:#8f2630;color:#ff7580">Remove bike</button>':'')+'</div></article>';
  }
  function renderBikes(){
    var q=($('bikeSearch').value||'').trim().toLowerCase();
    var matches=bikes.filter(function(b){return (b.model+' '+b.owner+' '+(b.note||'')).toLowerCase().indexOf(q)>=0;});
    $('bikeGrid').innerHTML=matches.length?matches.map(function(b){return bikeCard(b,true);}).join(''):'<div class="empty-state">'+(q?'No bikes or riders match that search.':'The garage is waiting. Join the crew and share your CVT ride.')+'</div>';
    var featured=bikes.filter(function(b){return b.featured;});
    $('featuredBikeGrid').innerHTML=featured.length?featured.map(function(b){return bikeCard(b,false);}).join(''):'<div class="empty-state">No bikes featured yet. The admins will spotlight crew rides here.</div>';
    var mine=me()?bikes.filter(function(b){return b.owner_id===me().id;}):[];
    $('myBikeGrid').innerHTML=mine.length?mine.map(function(b){return bikeCard(b,false,true);}).join(''):'<div class="empty-state">You have not added a motorcycle yet. Add each bike separately; you can add multiple motorcycles.</div>';
  }
  async function toggleFeaturedBike(id){
    if(!admin())return note('Admin access required.');
    var bike=bikes.find(function(x){return x.id===id;});if(!bike)return;
    var result=await db.from('bikes').update({featured:!bike.featured}).eq('id',id);
    if(result.error)return fail(result.error,'Run the bike-feature migration in Supabase before featuring bikes.');
    await load();note(bike.featured?'Bike removed from Featured Bikes.':'Bike featured on the Home page.');
  }
  async function removeBike(id){
    if(!admin())return note('Admin access required.');
    var bike=bikes.find(function(x){return x.id===id;});if(!bike)return;
    if(!confirm('Remove '+bike.model+' by '+bike.owner+' from the member garage? This also deletes its uploaded photo.'))return;
    var result=await db.from('bikes').delete().eq('id',id);
    if(result.error)return fail(result.error,'Could not remove this bike. Confirm your admin role and bike removal policies in Supabase.');
    if(bike.image_path){var photo=await db.storage.from('bike-photos').remove([bike.image_path]);if(photo.error)console.warn('Bike photo cleanup failed:',photo.error);}
    await load();note('Bike removed from the member garage.');
  }
  function authForm(mode){
    open('<h2>'+(mode==='register'?'Join the crew':'Welcome back')+'</h2><p class="sub">'+(mode==='register'?'Create your shared rider profile.':'Log in to your rider profile.')+'</p><form class="form" id="sbAuth">'+
      (mode==='register'?'<div class="field"><label>Rider name</label><input name="name" required maxlength="50"></div><div class="field"><label>CVT bike (optional)</label><input name="bike" maxlength="60"></div>':'')+
      '<div class="field"><label>Email</label><input name="email" type="email" required autocomplete="email"></div><div class="field"><label>Password</label><input name="password" type="password" required minlength="8" autocomplete="'+(mode==='register'?'new-password':'current-password')+'"></div><button class="btn btn-red">'+(mode==='register'?'Create account':'Log in')+'</button><div class="form-note">'+(mode==='register'?'Already a member?':'New to the crew?')+' <a id="sbSwitch" href="#" style="color:#ff5965">'+(mode==='register'?'Log in':'Create an account')+'</a></div></form>');
    $('sbSwitch').onclick=function(e){e.preventDefault();authForm(mode==='register'?'login':'register');};
    $('sbAuth').onsubmit=async function(e){
      e.preventDefault();var f=new FormData(e.target), email=String(f.get('email')).trim().toLowerCase(), pw=String(f.get('password')), result;
      if(mode==='register'){
        result=await db.auth.signUp({email:email,password:pw,options:{data:{name:String(f.get('name')).trim(),bike:String(f.get('bike')||'').trim()}}});
        if(result.error)return fail(result.error);
        close();if(!result.data.session)note('Check your email to confirm your account, then log in.');else note('Account created. Welcome to the crew!');
      }else{
        result=await db.auth.signInWithPassword({email:email,password:pw});
        if(result.error)return fail(result.error,'Could not log in.');close();note('Welcome back!');
      }
    };
  }
  function profileForm(){
    if(!profile)return note('Your profile is still loading.');
    open('<h2>Rider profile</h2><p class="sub">Your shared CVT Boyzz profile.</p><form class="form" id="sbProfile"><div class="field"><label>Rider name</label><input name="name" required maxlength="50" value="'+esc(profile.name)+'"></div><div class="field"><label>CVT bike</label><input name="bike" maxlength="60" value="'+esc(profile.bike)+'"></div><div class="field"><label>About you</label><textarea name="bio" maxlength="300">'+esc(profile.bio)+'</textarea></div><button class="btn btn-red">Save profile</button></form>');
    $('sbProfile').onsubmit=async function(e){e.preventDefault();var f=new FormData(e.target),r=await db.from('profiles').update({name:String(f.get('name')).trim(),bike:String(f.get('bike')).trim(),bio:String(f.get('bio')).trim()}).eq('id',me().id);if(r.error)return fail(r.error);close();await load();note('Profile saved.');};
  }
  function eventForm(kind){
    var eb=kind==='eb',tambike=kind==='tambike';
    if(!me())return authForm('login');
    if((!tambike&&!admin())||(eb&&!admin()))return note('Only admins can publish EB meetups. Members can publish Tambikes.');
    var title=eb?'Schedule an EB meetup':tambike?'Schedule a Tambike':'Post a ride agenda';
    var submit=eb?'Publish EB meetup':tambike?'Publish Tambike':'Publish ride event';
    open('<h2>'+title+'</h2><p class="sub">'+(eb?'Plan an admin-published eyeball meetup.':tambike?'Set up a crew Tambike.':'Share a Ride Agenda post with your crew.')+'</p><form class="form" id="sbEvent"><div class="field"><label>'+(eb||tambike?'Meetup name':'Event name')+'</label><input name="title" required maxlength="70"></div><div class="field"><label>Date</label><input name="event_date" type="date" required></div><div class="field"><label>Meet-up time</label><input name="event_time" required placeholder="6:00 AM"></div><div class="field"><label>Meet-up place</label><input name="place" required maxlength="100"></div><div class="field"><label>Details</label><textarea name="details" maxlength="300"></textarea></div><button class="btn btn-red">'+submit+'</button></form>');
    $('sbEvent').onsubmit=async function(e){e.preventDefault();var f=new FormData(e.target),r=await db.from('events').insert({kind:eb||tambike?'eb':'ride',meetup_type:eb?'eb':tambike?'tambike':'eb',title:String(f.get('title')).trim(),event_date:String(f.get('event_date')),event_time:String(f.get('event_time')).trim(),place:String(f.get('place')).trim(),details:String(f.get('details')).trim(),created_by:me().id});if(r.error)return fail(r.error,'Could not publish. Verify your role and run the latest Supabase migration.');close();await load();note(eb?'EB meetup scheduled.':tambike?'Tambike posted.':'Ride Agenda post published.');};
  }
  async function compressBikePhoto(file,crop){
    var bitmap=null,image=null,url=null;
    try{
      if(window.createImageBitmap)bitmap=await window.createImageBitmap(file);
      else{
        url=URL.createObjectURL(file);image=new Image();
        await new Promise(function(resolve,reject){image.onload=resolve;image.onerror=function(){reject(new Error('Could not read this photo.'));};image.src=url;});
      }
      var width=bitmap?bitmap.width:image.naturalWidth,height=bitmap?bitmap.height:image.naturalHeight;
      if(!width||!height)throw new Error('Could not read this photo.');
      var sourceCrop=null;
      if(crop){var targetWidth=1440,targetHeight=810,cover=Math.max(targetWidth/width,targetHeight/height)*(crop.zoom/100),cropWidth=Math.min(width,targetWidth/cover),cropHeight=Math.min(height,targetHeight/cover);sourceCrop={x:(width-cropWidth)*crop.x/100,y:(height-cropHeight)*crop.y/100,width:cropWidth,height:cropHeight};width=targetWidth;height=targetHeight;}
      var scale=Math.min(1,1440/Math.max(width,height)),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      if(!ctx)throw new Error('Photo compression is unavailable in this browser.');
      var types=['image/webp','image/jpeg'],qualities=[.82,.74,.66,.58,.5],best=null;
      for(var sizePass=0;sizePass<4;sizePass++){
        canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
        ctx.clearRect(0,0,canvas.width,canvas.height);
        var source=bitmap||image;if(sourceCrop)ctx.drawImage(source,sourceCrop.x,sourceCrop.y,sourceCrop.width,sourceCrop.height,0,0,canvas.width,canvas.height);else ctx.drawImage(source,0,0,canvas.width,canvas.height);
        for(var typeIndex=0;typeIndex<types.length;typeIndex++){
          var type=types[typeIndex];if(type==='image/jpeg'){ctx.globalCompositeOperation='destination-over';ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.globalCompositeOperation='source-over';}
          for(var qi=0;qi<qualities.length;qi++){
            var blob=await new Promise(function(resolve){canvas.toBlob(resolve,type,qualities[qi]);});
            if(!blob||!blob.size||blob.type!==type)continue;
            if(!best||blob.size<best.size)best=blob;
            if(blob.size<=900*1024)return blob;
          }
        }
        scale*=.8;
      }
      if(!best)throw new Error('Could not compress this photo. Try another image.');
      if(best.size>5*1024*1024)throw new Error('This photo is still over Supabase’s 5 MB upload limit. Try a smaller image.');
      return best;
    }finally{if(bitmap&&bitmap.close)bitmap.close();if(url)URL.revokeObjectURL(url);}
  }
  function bikeForm(id){
    if(!me())return authForm('register');
    var bike=id?bikes.find(function(x){return x.id===id;}):null;if(id&&(!bike||bike.owner_id!==me().id))return note('You can only edit a bike on your own profile.');
    var editing=!!bike,oldPath=bike&&bike.image_path||null,photoUrl=bike&&bike.photo||'',title=editing?'Edit motorcycle':'Add a motorcycle';
    open('<h2>'+title+'</h2><p class="sub">'+(editing?'Update your bike details or choose a new photo and crop it before saving.':'Add each bike separately. You can add multiple motorcycles to your profile.')+'</p><form class="form" id="sbBike"><div class="field"><label>Bike model</label><input name="model" required maxlength="70" placeholder="e.g. Honda Click 160" value="'+esc(bike&&bike.model||'')+'"></div><div class="field"><label for="bikePhoto">Bike photo (optional)</label><input id="bikePhoto" name="photo" type="file" accept="image/jpeg,image/png,image/webp"><div id="bikeCropFrame" style="display:'+(photoUrl?'block':'none')+';aspect-ratio:16/9;width:100%;overflow:hidden;background:#050505;border:1px solid #303034;border-radius:8px;margin-top:10px"><img id="bikePhotoPreview" alt="Bike photo crop preview" src="'+esc(photoUrl)+'" style="width:100%;height:100%;object-fit:contain;object-position:50% 50%;display:block"></div><label style="display:flex;align-items:center;gap:8px;margin-top:10px"><input id="bikeCropToggle" type="checkbox" style="width:auto"> Crop photo to the bike card</label><div id="bikeCropControls" hidden class="form" style="gap:8px;margin-top:10px"><label>Zoom <input id="bikeCropZoom" type="range" min="100" max="250" value="100"></label><label>Horizontal position <input id="bikeCropX" type="range" min="0" max="100" value="50"></label><label>Vertical position <input id="bikeCropY" type="range" min="0" max="100" value="50"></label><div class="form-note">Adjust the preview, then save to apply this crop to the uploaded image.</div></div><div id="bikePhotoHint" class="form-note">'+(editing?'Leave the photo empty to keep the current image.':'Choose a photo from your phone or computer.')+' Photos are resized and compressed before upload.</div></div><div class="field"><label>Note (optional)</label><input name="note" maxlength="100" value="'+esc(bike&&bike.note||'')+'"></div><button class="btn btn-red">'+(editing?'Save bike changes':'＋ Add bike to my profile')+'</button></form>');
    var photoInput=$('bikePhoto'),preview=$('bikePhotoPreview'),frame=$('bikeCropFrame'),hint=$('bikePhotoHint'),cropToggle=$('bikeCropToggle'),cropControls=$('bikeCropControls'),previewUrl='';
    function updateCropPreview(){var selected=photoInput.files&&photoInput.files[0];frame.style.display=selected||photoUrl?'block':'none';cropControls.hidden=!cropToggle.checked;preview.style.objectFit=cropToggle.checked?'cover':'contain';preview.style.objectPosition=$('bikeCropX').value+'% '+$('bikeCropY').value+'%';preview.style.transform=cropToggle.checked?'scale('+(Number($('bikeCropZoom').value)/100)+')':'none';}
    [cropToggle,$('bikeCropZoom'),$('bikeCropX'),$('bikeCropY')].forEach(function(control){control.addEventListener('input',updateCropPreview);control.addEventListener('change',updateCropPreview);});
    photoInput.onchange=function(){if(previewUrl)URL.revokeObjectURL(previewUrl);var selected=photoInput.files&&photoInput.files[0];if(!selected){hint.textContent=editing?'Leave the photo empty to keep the current image.':'Choose a photo from your phone or computer.';updateCropPreview();return;}previewUrl=URL.createObjectURL(selected);photoUrl=previewUrl;preview.src=previewUrl;hint.textContent=selected.name+' · '+(selected.size/1024/1024).toFixed(1)+' MB before compression';updateCropPreview();};
    $('sbBike').onsubmit=async function(e){
      e.preventDefault();var f=new FormData(e.target),file=f.get('photo'),path=null;
      if((!file||!file.size)&&editing&&cropToggle.checked&&photoUrl){try{var existingPhoto=await fetch(photoUrl);if(!existingPhoto.ok)throw new Error('The current photo could not be loaded.');var existingBlob=await existingPhoto.blob();file=new File([existingBlob],'bike-photo.'+(existingBlob.type==='image/png'?'png':existingBlob.type==='image/webp'?'webp':'jpg'),{type:existingBlob.type||'image/jpeg'});}catch(err){return fail(err,'Could not load the current photo for cropping. Choose the image again and retry.');}}
      if(file&&file.size){if(file.size>15*1024*1024)return note('Choose an original photo smaller than 15 MB.');if(['image/jpeg','image/png','image/webp'].indexOf(file.type)<0)return note('Use JPG, PNG, or WebP.');
        var crop=cropToggle.checked?{zoom:Number($('bikeCropZoom').value),x:Number($('bikeCropX').value),y:Number($('bikeCropY').value)}:null,optimized;try{optimized=await compressBikePhoto(file,crop);}catch(err){return fail(err,'Photo compression failed.');}
        var ext=optimized.type==='image/webp'?'webp':'jpg';path=me().id+'/'+crypto.randomUUID()+'.'+ext;var up=await db.storage.from('bike-photos').upload(path,optimized,{contentType:optimized.type,cacheControl:'31536000',upsert:false});if(up.error)return fail(up.error,'Photo upload failed.');
      }
      var values={model:String(f.get('model')).trim(),note:String(f.get('note')).trim()},r;
      if(editing){if(path)values.image_path=path;r=await db.from('bikes').update(values).eq('id',bike.id).eq('owner_id',me().id);if(r.error){if(path)await db.storage.from('bike-photos').remove([path]);return fail(r.error,'Could not update this bike.');}if(path&&oldPath){var cleanup=await db.storage.from('bike-photos').remove([oldPath]);if(cleanup.error)console.warn('Old bike photo cleanup failed:',cleanup.error);}}
      else{values.owner_id=me().id;values.image_path=path;r=await db.from('bikes').insert(values);if(r.error){if(path)await db.storage.from('bike-photos').remove([path]);return fail(r.error,'Could not add bike.');}}
      close();await load();note(editing?'Bike details and photo updated.':'Motorcycle added to your profile and the shared garage.');
    };
  }
  async function toggleRsvp(id){
    if(!me())return authForm('login');
    var r=rsvps.has(id)?await db.from('event_rsvps').delete().eq('event_id',id).eq('user_id',me().id):await db.from('event_rsvps').insert({event_id:id,user_id:me().id});
    if(r.error)return fail(r.error);await load();
  }
  async function removeEvent(id){
    if(!admin()||!confirm('Remove this event?'))return;
    var r=await db.from('events').delete().eq('id',id);if(r.error)return fail(r.error);await load();note('Event removed.');
  }
  async function qrModal(id){
    var e=events.find(function(x){return x.id===id;});if(!e||!admin())return;
    var sec=await db.from('event_checkin_secrets').select('token').eq('event_id',id).maybeSingle();
    if(sec.error||!sec.data)return fail(sec.error,'Could not load check-in QR.');
    var site=localStorage.getItem('cvtBoyzzPublishedUrl')||((location.protocol==='https:'||location.protocol==='http:')?location.href.split('#')[0]:'');
    var target=site?site.split('#')[0]+'#eb-checkin='+encodeURIComponent(id)+'&token='+encodeURIComponent(sec.data.token):'';
    open('<h2>EB check-in QR</h2><p class="sub">'+esc(e.title)+' · '+esc(e.event_date)+' at '+esc(e.event_time)+'</p><div style="text-align:center;background:#fff;padding:16px;border-radius:8px;min-height:230px;display:grid;place-items:center">'+(target?'<img width="210" height="210" alt="EB attendance QR code" src="https://api.qrserver.com/v1/create-qr-code/?size=210x210&data='+encodeURIComponent(target)+'">':'<span style="color:#111;font-size:13px">Enter the published website address to create this QR.</span>')+'</div><form class="form" id="sbSite" style="margin-top:14px"><div class="field"><label>Published website address</label><input name="site" type="url" required placeholder="https://your-site.pages.dev" value="'+esc(site)+'"></div><button class="btn btn-red">Update QR link</button><div class="form-note">Riders scan, log in, and check-in is saved to the shared database. QR generation needs internet.</div></form>');
    $('sbSite').onsubmit=function(ev){ev.preventDefault();localStorage.setItem('cvtBoyzzPublishedUrl',new FormData(ev.target).get('site').trim());qrModal(id);};
  }
  async function roster(id){
    if(!admin())return;
    var r=await db.from('eb_attendance').select('user_id,checked_in_at').eq('event_id',id).order('checked_in_at');if(r.error)return fail(r.error);
    var ids=r.data.map(function(x){return x.user_id;}), names={};
    if(ids.length){var p=await db.from('profiles').select('id,name').in('id',ids);if(p.error)return fail(p.error);names=Object.fromEntries(p.data.map(function(x){return [x.id,x.name];}));}
    var e=events.find(function(x){return x.id===id;});
    open('<h2>EB attendance</h2><p class="sub">'+esc(e?e.title:'Meetup')+' · '+r.data.length+' arrived</p><div class="form">'+(r.data.length?r.data.map(function(x){return '<div class="event-meta"><span>'+esc(names[x.user_id]||'Crew member')+'</span><span>'+esc(new Date(x.checked_in_at).toLocaleTimeString('en-PH',{hour:'numeric',minute:'2-digit'}))+'</span></div>';}).join(''):'<p class="form-note">No one has checked in yet.</p>')+'</div>');
  }
  async function startMemberScan(eventId){
    if(!admin())return note('Admin access required.');
    if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia||!window.BarcodeDetector)return note('QR scanning needs a recent Android Chrome browser over HTTPS.');
    var event=events.find(function(e){return e.id===eventId;});if(!event||event.kind!=='eb')return note('Choose an EB meetup first.');
    open('<h2>Scan member pass</h2><p class="sub">'+esc(event.title)+' · Point the camera at the rider’s permanent QR.</p><div class="member-scanner"><video id="memberScanVideo" playsinline muted></video><p id="memberScanStatus" class="form-note">Starting camera…</p></div>');
    try{
      var detector=new BarcodeDetector({formats:['qr_code']}),video=$('memberScanVideo');memberScanStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});video.srcObject=memberScanStream;await video.play();memberScanActive=true;$('memberScanStatus').textContent='Ready. Hold the member QR inside the camera frame.';
      async function scanFrame(){if(!memberScanActive||!backdrop.classList.contains('open'))return;try{var codes=await detector.detect(video);if(codes.length){var match=/^CVT-MEMBER:([0-9a-f-]{36})$/i.exec(codes[0].rawValue||'');if(!match){$('memberScanStatus').textContent='That QR is not a CVT Boyzz member pass. Keep scanning.';}else{memberScanActive=false;$('memberScanStatus').textContent='Saving attendance…';var result=await db.rpc('admin_check_in_member_qr',{p_event_id:eventId,p_member_token:match[1]});if(result.error){$('memberScanStatus').textContent=result.error.message||'Check-in could not be saved.';memberScanActive=true;}else{var row=Array.isArray(result.data)?result.data[0]:result.data;if(!row){$('memberScanStatus').textContent='Member pass was not recognized.';memberScanActive=true;}else{$('memberScanStatus').textContent=(row.already_checked?'Already checked in: ':'Checked in: ')+(row.member_name||'CVT member');await load();setTimeout(close,1200);return;}}}}}catch(err){if(memberScanActive)$('memberScanStatus').textContent='Camera scan error. Check camera permission and try again.';}if(memberScanActive)requestAnimationFrame(scanFrame);}
      requestAnimationFrame(scanFrame);
    }catch(err){$('memberScanStatus').textContent='Camera unavailable. Allow camera access and try again.';}
  }
  async function checkin(){
    var q=new URLSearchParams(location.hash.slice(1)),id=q.get('eb-checkin'),token=q.get('token');
    if(!id||!token)return;
    if(!me()){authForm('login');return;}
    var r=await db.rpc('check_in_eb',{p_event_id:id,p_token:token});
    history.replaceState(null,'',location.pathname+location.search);
    if(r.error)return fail(r.error,'Check-in failed. Ask the host for a current QR.');
    await load();$('ebs').scrollIntoView();note('You’re checked in. Welcome to the EB!');
  }
  function intercomStatus(message){if($('intercomStatus'))$('intercomStatus').textContent=message;}
  function intercomRenderMembers(){
    var list=$('intercomParticipants');if(!list)return;
    var people=Object.keys(intercomMembers).map(function(id){return intercomMembers[id];});
    list.innerHTML=people.length?people.map(function(person){return '<div class="intercom-rider"><span class="intercom-dot"></span><span>'+esc(person.name)+(person.id===intercomPeerId?' <small>(you)</small>':'')+'</span></div>';}).join(''):'<div class="empty-state">No riders in the room yet.</div>';
  }
  function intercomSetTalking(talking){
    if(!intercomStream)return;
    intercomStream.getAudioTracks().forEach(function(track){track.enabled=!!talking;});
    var button=$('intercomTalkBtn');if(button){button.setAttribute('aria-pressed',talking?'true':'false');button.textContent=talking?'Talking · release to mute':'Hold to talk';}
    if(talking)intercomStatus('Your mic is live. Release the button to mute.');
    else if(intercomChannel)intercomStatus('Connected · hold to talk. Your mic is muted.');
  }
  function intercomRemovePeer(id){
    var state=intercomPeers[id];if(!state)return;
    try{state.pc.close();}catch(_e){}
    delete intercomPeers[id];
    var audio=$('intercomAudio');if(audio){var el=audio.querySelector('[data-intercom-peer="'+CSS.escape(id)+'"]');if(el)el.remove();}
  }
  function intercomSendSignal(to,kind,fields){
    if(!intercomChannel)return Promise.resolve();
    return intercomChannel.send({type:'broadcast',event:'signal',payload:Object.assign({from:intercomPeerId,to:to,kind:kind},fields||{})});
  }
  function intercomCreatePeer(id){
    if(intercomPeers[id])return intercomPeers[id];
    var pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]}),state={pc:pc,offerStarted:false,remoteReady:false,candidates:[]};
    intercomPeers[id]=state;
    if(intercomStream)intercomStream.getTracks().forEach(function(track){pc.addTrack(track,intercomStream);});
    pc.onicecandidate=function(event){if(event.candidate)intercomSendSignal(id,'candidate',{candidate:event.candidate.toJSON()}).catch(function(err){console.warn('Intercom signal failed',err);});};
    pc.ontrack=function(event){
      var holder=$('intercomAudio');if(!holder)return;
      var audio=holder.querySelector('[data-intercom-peer="'+CSS.escape(id)+'"]');
      if(!audio){audio=document.createElement('audio');audio.autoplay=true;audio.playsInline=true;audio.dataset.intercomPeer=id;audio.setAttribute('aria-label','Intercom audio from '+(intercomMembers[id]&&intercomMembers[id].name||'crew rider'));holder.appendChild(audio);}
      audio.srcObject=event.streams[0];audio.play().catch(function(){intercomStatus('Joined · tap once on the page to enable speaker audio.');});
    };
    pc.onconnectionstatechange=function(){if(pc.connectionState==='failed'||pc.connectionState==='closed')intercomRemovePeer(id);};
    return state;
  }
  async function intercomMaybeOffer(id){
    if(!intercomPeerId||intercomPeerId.localeCompare(id)>=0)return;
    var state=intercomCreatePeer(id);if(state.offerStarted)return;state.offerStarted=true;
    try{var offer=await state.pc.createOffer();await state.pc.setLocalDescription(offer);await intercomSendSignal(id,'offer',{sdp:state.pc.localDescription.toJSON()});}
    catch(err){state.offerStarted=false;console.warn('Intercom offer failed',err);}
  }
  async function intercomHandleSignal(payload){
    if(!payload||payload.to!==intercomPeerId||payload.from===intercomPeerId||!payload.from)return;
    if(!intercomMembers[payload.from]){if(intercomPendingSignals.length<40)intercomPendingSignals.push(payload);return;}
    if(payload.kind==='leave'){intercomRemovePeer(payload.from);return;}
    var state=intercomCreatePeer(payload.from),pc=state.pc;
    try{
      if(payload.kind==='offer'){
        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));state.remoteReady=true;
        while(state.candidates.length)await pc.addIceCandidate(new RTCIceCandidate(state.candidates.shift()));
        var answer=await pc.createAnswer();await pc.setLocalDescription(answer);await intercomSendSignal(payload.from,'answer',{sdp:pc.localDescription.toJSON()});
      }else if(payload.kind==='answer'&&!state.remoteReady){
        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));state.remoteReady=true;
        while(state.candidates.length)await pc.addIceCandidate(new RTCIceCandidate(state.candidates.shift()));
      }else if(payload.kind==='candidate'){
        if(state.remoteReady)await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));else state.candidates.push(payload.candidate);
      }
    }catch(err){console.warn('Intercom connection failed',err);}
  }
  function intercomRefreshMembers(){
    if(!intercomChannel)return;
    var presence=intercomChannel.presenceState(),next=Object.create(null);
    Object.keys(presence).forEach(function(key){(presence[key]||[]).forEach(function(meta){var id=meta.peer_id||key;next[id]={id:id,name:meta.name||'Crew rider'};});});
    Object.keys(intercomPeers).forEach(function(id){if(!next[id])intercomRemovePeer(id);});
    intercomMembers=next;intercomRenderMembers();
    Object.keys(next).forEach(function(id){if(id!==intercomPeerId){intercomCreatePeer(id);intercomMaybeOffer(id);}});
    var pending=intercomPendingSignals;intercomPendingSignals=[];
    pending.forEach(function(signal){if(intercomMembers[signal.from])intercomHandleSignal(signal);});
    if(Object.keys(next).length>6){intercomLeave(false).then(function(){note('The Intercom room is full. It supports up to 6 riders.');});return;}
    if(intercomChannel)intercomStatus('Connected · '+Object.keys(next).length+' rider'+(Object.keys(next).length===1?'':'s')+' · your mic is muted.');
  }
  async function intercomJoin(){
    if(!me()||!profile||(profile.account_status||'active')!=='active')return authForm('login');
    if(intercomChannel)return;
    if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia)return note('This browser cannot access a microphone. Open the site in a current mobile browser.');
    var join=$('intercomJoinBtn');if(join)join.disabled=true;
    intercomStatus('Requesting microphone access…');
    try{
      intercomStream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
      intercomStream.getAudioTracks().forEach(function(track){track.enabled=false;});
      intercomPeerId=me().id+':'+crypto.randomUUID();
      var channel=db.channel('cvt-boyzz-intercom',{config:{private:true,presence:{key:intercomPeerId},broadcast:{self:false}}});intercomChannel=channel;
      channel.on('broadcast',{event:'signal'},function(message){intercomHandleSignal(message.payload);});
      channel.on('presence',{event:'sync'},intercomRefreshMembers);
      channel.on('presence',{event:'join'},intercomRefreshMembers);
      channel.on('presence',{event:'leave'},intercomRefreshMembers);
      await new Promise(function(resolve,reject){
        var settled=false,timer=setTimeout(function(){if(!settled){settled=true;reject(new Error('Could not connect to the Intercom room.'));}},20000);
        channel.subscribe(async function(status){
          if(status==='SUBSCRIBED'&&!settled){try{await channel.track({peer_id:intercomPeerId,user_id:me().id,name:profile.name||'Crew rider'});settled=true;clearTimeout(timer);resolve();}catch(err){settled=true;clearTimeout(timer);reject(err);}}
          else if(['CHANNEL_ERROR','TIMED_OUT','CLOSED'].indexOf(status)>=0&&!settled){settled=true;clearTimeout(timer);reject(new Error('Supabase Realtime could not connect. Check the intercom policy and internet connection.'));}
        });
      });
      if(join)join.classList.add('hidden');$('intercomLeaveBtn').classList.remove('hidden');$('intercomTalkBtn').classList.remove('hidden');$('intercomTalkBtn').disabled=false;
      intercomRefreshMembers();
    }catch(err){await intercomLeave(false);if(join)join.disabled=false;intercomStatus('Not connected.');fail(err,'Could not join the Intercom room. Check microphone permission and Supabase Realtime setup.');}
  }
  async function intercomLeave(showStatus){
    var channel=intercomChannel;
    if(intercomStream)intercomSetTalking(false);
    Object.keys(intercomPeers).forEach(function(id){if(channel)channel.send({type:'broadcast',event:'signal',payload:{from:intercomPeerId,to:id,kind:'leave'}});intercomRemovePeer(id);});
    intercomChannel=null;
    if(channel){try{await channel.untrack();}catch(_e){}try{await db.removeChannel(channel);}catch(_e){}}
    if(intercomStream){intercomStream.getTracks().forEach(function(track){track.stop();});intercomStream=null;}
    intercomPeerId=null;intercomMembers=Object.create(null);intercomPendingSignals=[];
    if($('intercomAudio'))$('intercomAudio').replaceChildren();
    if($('intercomParticipants'))$('intercomParticipants').innerHTML='<div class="empty-state">No riders in the room yet.</div>';
    if($('intercomJoinBtn')){$('intercomJoinBtn').classList.remove('hidden');$('intercomJoinBtn').disabled=false;}
    if($('intercomLeaveBtn'))$('intercomLeaveBtn').classList.add('hidden');
    if($('intercomTalkBtn')){$('intercomTalkBtn').classList.add('hidden');$('intercomTalkBtn').disabled=true;$('intercomTalkBtn').textContent='Hold to talk';}
    if(showStatus!==false)intercomStatus('You left the Intercom room.');
  }
  if($('intercomJoinBtn'))$('intercomJoinBtn').onclick=intercomJoin;
  if($('intercomLeaveBtn'))$('intercomLeaveBtn').onclick=function(){intercomLeave(true);};
  if($('intercomTalkBtn')){
    var talkButton=$('intercomTalkBtn');
    talkButton.addEventListener('pointerdown',function(e){e.preventDefault();if(intercomStream)intercomSetTalking(true);});
    window.addEventListener('pointerup',function(){intercomSetTalking(false);});
    window.addEventListener('pointercancel',function(){intercomSetTalking(false);});
    talkButton.addEventListener('keydown',function(e){if((e.code==='Space'||e.code==='Enter')&&!e.repeat){e.preventDefault();intercomSetTalking(true);}});
    window.addEventListener('keyup',function(e){if(e.code==='Space'||e.code==='Enter')intercomSetTalking(false);});
  }
  document.addEventListener('visibilitychange',function(){if(document.hidden)intercomSetTalking(false);});
  window.addEventListener('pagehide',function(){intercomLeave(false);});
  $('closeModal').onclick=close;backdrop.addEventListener('click',function(e){if(e.target===backdrop)close();});
  $('closeModal').onclick=close;backdrop.addEventListener('click',function(e){if(e.target===backdrop)close();});
  $('loginBtn').onclick=function(){authForm('login');};$('joinBtn').onclick=function(){authForm('register');};
  $('editProfileBtn').onclick=profileForm;$('profileBtn').onclick=function(e){if(document.body.dataset.page==='profile'){e.preventDefault();profileForm();}};
  $('adminPostRide').onclick=function(){eventForm('ride');};$('adminPostEb').onclick=function(){eventForm('eb');};$('adminPostTambike').onclick=function(){eventForm('tambike');};
  $('logoutBtn').onclick=async function(){var result=await db.auth.signOut({scope:'local'});if(result.error)return fail(result.error,'Logout failed. Please try again.');session=null;profile=null;location.replace('index.html?loggedout=1');};
  $('heroJoin').onclick=function(){me()?profileForm():authForm('register');};$('bottomJoin').onclick=function(){me()?profileForm():authForm('register');};
  $('addEventBtn').onclick=function(){eventForm('ride');};$('addEbBtn').onclick=function(){eventForm('eb');};$('memberTambikeBtn').onclick=function(){eventForm('tambike');};$('uploadBikeBtn').onclick=bikeForm;$('profileAddBike').onclick=bikeForm;
  $('bikeSearch').addEventListener('input',renderBikes);
  function gridClick(e){var r=e.target.closest('[data-sbrsvp]'),d=e.target.closest('[data-sbremove]'),q=e.target.closest('[data-sbqr]'),a=e.target.closest('[data-sbroster]'),scan=e.target.closest('[data-sbscanmember]');if(r)toggleRsvp(r.dataset.sbrsvp);if(d)removeEvent(d.dataset.sbremove);if(q)qrModal(q.dataset.sbqr);if(a)roster(a.dataset.sbroster);if(scan)startMemberScan(scan.dataset.sbscanmember);}
  $('eventGrid').addEventListener('click',gridClick);$('ebGrid').addEventListener('click',gridClick);if($('ebRecapGrid'))$('ebRecapGrid').addEventListener('click',gridClick);$('year').textContent=new Date().getFullYear();
  $('adminUsers').addEventListener('change',async function(e){var sel=e.target.closest('[data-role-user]');if(!sel||!admin())return;var r=await db.rpc('admin_set_member_role',{p_user_id:sel.dataset.roleUser,p_role:sel.value});if(r.error){await load();return fail(r.error,'Could not update this member role. Run the account-management migration.');}await load();note('Member role updated.');});
  $('adminUsers').addEventListener('click',async function(e){var btn=e.target.closest('[data-account-action]');if(!btn||!admin())return;var id=btn.dataset.accountUser,action=btn.dataset.accountAction,name=btn.dataset.accountName||'this account';if(action==='remove'){if(!confirm('Permanently remove '+name+'? Their sign-in, profile, bikes, and attendance will be deleted. This cannot be undone.'))return;var removed=await db.functions.invoke('admin-delete-member',{body:{user_id:id}});if(removed.error)return fail(removed.error,'Account removal needs the admin-delete-member Supabase Edge Function deployed.');await load();note('Account permanently removed.');return;}var labels={disable:'Disable this account? The rider will be signed out and blocked until an admin restores access.',ban:'Ban this rider? They will be signed out and blocked until an admin restores access.',active:'Restore this rider’s access?'};if(!confirm(labels[action]||'Apply account change?'))return;var r=await db.rpc('admin_set_member_status',{p_user_id:id,p_status:action});if(r.error){await load();return fail(r.error,'Could not update this account. Run the account-management migration.');}await load();note(action==='active'?'Account access restored.':action==='ban'?'Account banned.':'Account disabled.');});
  document.addEventListener('click',function(e){var toggle=e.target.closest('[data-feature-bike]'),remove=e.target.closest('[data-remove-bike]'),edit=e.target.closest('[data-edit-bike]');if(toggle)toggleFeaturedBike(toggle.dataset.featureBike);if(remove)removeBike(remove.dataset.removeBike);if(edit)bikeForm(edit.dataset.editBike);});
  db.auth.onAuthStateChange(function(_event,next){session=next;setTimeout(async function(){try{await load();protectRoute();await checkin();}catch(err){fail(err,'Could not load shared data. Check the setup steps.');}},0);});
  window.addEventListener('pageshow',async function(ev){if(!ev.persisted||!['profile','admin','intercom'].includes(document.body.dataset.page))return;document.body.classList.remove('route-ready');try{var fresh=await db.auth.getSession();session=fresh.data.session;await load();protectRoute();}catch(err){location.replace('index.html?signin=1');}});
  try{var s=await db.auth.getSession();if(s.error)throw s.error;session=s.data.session;await load();if(!protectRoute())return;await checkin();if(new URLSearchParams(location.search).has('signin')&&!me())authForm('login');if(new URLSearchParams(location.search).has('loggedout'))note('You are logged out.');if(new URLSearchParams(location.search).has('denied'))note('Admin access required.');if(new URLSearchParams(location.search).has('account'))note('Account access is inactive. Contact a crew admin.');}
  catch(err){fail(err,'Could not connect. Verify Supabase URL, publishable key, and SQL setup.');}
})();
