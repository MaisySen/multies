// Multies • Maisy. The workspace owns chat, data access and preferences.
const modelURL = new URL('./maisy.glb', import.meta.url)
const posterURL = new URL('./maisy.webp', import.meta.url)
const sounds = {
  task: new URL('./audio/Task.wav', import.meta.url),
  approval: new URL('./audio/Approval.wav', import.meta.url),
  notification: new URL('./audio/Note.wav', import.meta.url),
  pet: new URL('./audio/Pet.wav', import.meta.url),
}
const work = {
  task: 'Task completed',
  approval: 'Request approved',
  notification: 'New notification',
}
const statusText = { idle: '', thinking: 'Thinking…', responding: 'Responding…', error: 'Couldn’t finish. Open chat to retry.' }
const vertexShader = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec4 paint;
uniform mat4 world;
out vec3 color;
void main(){
  vec4 p = world * vec4(position,1.);
  gl_Position = vec4(p.xy/3.135,-p.z/5.,1.);
  color = paint.rgb;
}`
const fragmentShader = `#version 300 es
precision highp float;
in vec3 color;
out vec4 pixel;
void main(){
  vec3 c = max(color,vec3(0.));
  pixel=vec4(mix(12.92*c,1.055*pow(c,vec3(1./2.4))-.055,step(vec3(.0031308),c)),1.);
}`

function multiply(a, b, out) {
  for (let i = 0; i < 16; i += 4) {
    for (let j = 0; j < 4; ++j) {
      out[i+j] = a[j]*b[i] + a[j+4]*b[i+1] + a[j+8]*b[i+2] + a[j+12]*b[i+3]
    }
  }
}

// Emit a right-handed, Y-up transform around a Blender pivot.
function localMatrix(out, pos, motion) {
  const [pitch=0,roll=0,yaw=0,x=0,y=0,s=1,h=1] = motion || []
  const a=Math.cos(pitch), b=Math.sin(pitch), c=Math.cos(yaw), d=Math.sin(yaw)
  const e=Math.cos(roll), f=Math.sin(roll)
  out.set([
    c*e*s, -f*s, -d*e*s, 0,
    (c*f*a+d*b)*h,e*a*h,(c*b-d*f*a)*h,0,
    (d*a-c*f*b)*s,-e*b*s,(d*f*b+c*a)*s,0,
    pos[0]+x,pos[1]+y,pos[2],1,
  ])
}

// Only the supplied GLB layout is supported. It contains no external references.
function readModel(bytes) {
  const view = new DataView(bytes)
  const u32 = i => view.getUint32(i, true)
  if (u32(0)!==0x46546c67 || u32(4)!==2 || u32(8)!==bytes.byteLength || u32(16)!==0x4e4f534a) throw Error('Invalid Maisy asset')
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,u32(12))))
  const offset = 28+u32(12)
  if (u32(offset-4)!==0x004e4942 || doc.buffers.length!==1 || doc.buffers[0].uri) throw Error('Unsupported Maisy asset')
  function data(i, type, width) {
    const a=doc.accessors[i], v=doc.bufferViews[a.bufferView]
    if (a.componentType!==type || v.byteStride || v.byteLength!==a.count*width) throw Error('Wrong Maisy layout')
    return new Uint8Array(bytes, offset+(v.byteOffset||0), v.byteLength)
  }
  return { nodes:doc.nodes, meshes:doc.meshes.map(m=>{
    const p=m.primitives[0]
    return [data(p.attributes.POSITION,5126,12),data(p.attributes.COLOR_0,5123,8),data(p.indices,5123,2)]
  }) }
}
function renderer(gl, model) {
  const program=gl.createProgram()
  const buffers=[], vaos=[]
  function dispose(){
    vaos.forEach(v=>gl.deleteVertexArray(v))
    buffers.forEach(b=>gl.deleteBuffer(b))
    gl.useProgram(null)
    gl.deleteProgram(program)
  }
  function shader(type,src){
    const sh=gl.createShader(type)
    gl.shaderSource(sh,src)
    gl.compileShader(sh)
    if (!gl.getShaderParameter(sh,gl.COMPILE_STATUS)) {
      const why=gl.getShaderInfoLog(sh)
      gl.deleteShader(sh)
      throw Error(why)
    }
    gl.attachShader(program,sh)
    gl.deleteShader(sh)
  }
  try {
    shader(gl.VERTEX_SHADER,vertexShader)
    shader(gl.FRAGMENT_SHADER,fragmentShader)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
    gl.useProgram(program)
    const world=gl.getUniformLocation(program,'world')
    gl.enable(gl.DEPTH_TEST)
    gl.enable(gl.CULL_FACE)
    gl.clearColor(0,0,0,0)
    function upload(target, data) {
      const b=gl.createBuffer()
      buffers.push(b)
      gl.bindBuffer(target,b)
      gl.bufferData(target,data,gl.STATIC_DRAW)
    }
    const meshes=model.meshes.map(([v,c,f])=>{
      const vao=gl.createVertexArray()
      vaos.push(vao)
      gl.bindVertexArray(vao)
      upload(gl.ARRAY_BUFFER,v)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0)
      upload(gl.ARRAY_BUFFER,c)
      gl.enableVertexAttribArray(1)
      gl.vertexAttribPointer(1,4,gl.UNSIGNED_SHORT,true,0,0)
      upload(gl.ELEMENT_ARRAY_BUFFER,f)
      return {vao,count:f.byteLength/2}
    })
    const nodes=model.nodes.map(n=>({...n,local:new Float32Array(16),world:new Float32Array(16)}))
    function visit(i,parent,pose) {
      const n=nodes[i]
      localMatrix(n.local,n.translation,pose[n.name])
      if (parent) multiply(parent,n.local,n.world)
      else n.world.set(n.local)
      if (n.mesh!==undefined) {
        const m=meshes[n.mesh]
        gl.uniformMatrix4fv(world,false,n.world)
        gl.bindVertexArray(m.vao)
        gl.drawElements(gl.TRIANGLES,m.count,gl.UNSIGNED_SHORT,0)
      }
      if (n.children) for (const id of n.children) visit(id,n.world,pose)
    }
    return { dispose, draw(pose) {
      gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight)
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
      visit(0,null,pose)
    }}
  } catch (e) { dispose(); throw e }
}

const bound=(x,a=-1,b=1)=>Math.max(a,Math.min(b,x))
const {sin,cos,exp,PI}=Math

function motion(t, gaze, rest, state, event, age, happy) {
  const awake=1-rest
  const amp=(kind,duration)=>event===kind && age<duration ? sin(PI*age/duration)**2 : 0
  const task=amp('task',1.2), approved=amp('approval',1.35)
  const note=amp('notification',1.18), think=state==='thinking'? awake:0, speak=state==='responding'?awake:0
  const breath=.009*sin(t*2.25)*awake+.006*sin(t*1.45)*rest
  const x=gaze.x*awake, y=gaze.y*awake
  const tilt=.065*happy*sin(7*t)-.12*note+.115*think
  const pitch=.12*y+.125*rest+.10*approved*sin(10*age)+.07*task+.038*speak*sin(11*t)-.04*happy-.055*think
  const pose={
    Body:[0,.009*sin(2*t)*awake,.031*x,0,0,1+.022*rest,1+breath-.14*rest],
    Head:[bound(pitch,-.23,.19),.05*x+tilt-.18*rest,.205*x+.05*note*sin(11*age),
      .036*x+.042*happy*sin(6*t)-.08*rest,1.5*breath-.18*rest+.03*happy+.059*note+.035*task],
    Tail:[.045*cos(1.8*t)*awake,-.16*rest+.065*sin(1.65*t)*awake+.045*happy*sin(6*t)+.05*task+.044*think*sin(5*t),.035*sin(2*t)*awake],
  }
  for (const [side,sign] of [['L',-1],['R',1]]) {
    const twitch=Math.max(0,sin(1.4*t+sign))**16*.055
    pose['Ear.'+side]=[.09*rest+.05*happy-.045*think,sign*(.13*rest+.06*happy+awake*(twitch+.09*note+.045*task+.045*speak))]
    pose['Paw.'+side]=[0,sign*.07*task,0,0,.08*task]
  }
  return pose
}

/** Mount into an empty, positioned square. Does not inspect the page or call an AI service. */
export function mountMaisy(host, options={}) {
  const ac=new AbortController()
  const {signal}=ac
  const listen=(el,type,fn,opts)=>el.addEventListener(type,fn,{signal,...opts})
  const make=(tag,style,parent)=>{
    const el=document.createElement(tag)
    Object.assign(el.style,style)
    parent.appendChild(el)
    return el
  }
  const wrap=make('div',{position:'absolute',inset:'0',pointerEvents:'none'},host)
  const decorative=!!options.decorative
  const btn=make(decorative?'div':'button',{
    position:'absolute',inset:'0',width:'100%',height:'100%',border:'none',margin:'0',
    padding:'0',background:'transparent',borderRadius:'40%',outlineOffset:'2px',
    touchAction:'none',pointerEvents:decorative?'none':'auto',cursor:'pointer',userSelect:'none',color:'inherit'
  },wrap)
  if (!decorative) {
    btn.type='button'
    btn.setAttribute('aria-label', options.label || 'Open Multies AI')
  }
  const fill={position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none'}
  const poster=make('img',{...fill,objectFit:'contain'},btn)
  poster.alt=''
  poster.draggable=false
  poster.src=posterURL.href
  const canvas=make('canvas',{...fill,visibility:'hidden'},btn)
  canvas.setAttribute('aria-hidden','true')
  const caption=make('div',{
    position:'absolute',bottom:'100%',right:'0',width:'max-content',boxSizing:'border-box',
    maxWidth:'min(232px,calc(100vw - 32px))',background:'#242329',color:'#fffdfa',
    font:'500 13px/1.4 system-ui, sans-serif',borderRadius:'14px',boxShadow:'0 2px 14px #16131c24',
    padding:'8px 12px',opacity:'0',pointerEvents:'none',overflowWrap:'anywhere',textAlign:'left'
  },wrap)
  caption.setAttribute('role','status')
  caption.setAttribute('aria-live','polite')
  caption.setAttribute('aria-atomic','true')
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)')
  let quiet=!!options.quiet, sound=!!options.sound, state='idle', event='', notice='', timer
  let currentAudio=null, gfx=null, model, visible=true, raf, last=0, started=performance.now()
  let lastEvent=-1e6, lastPat=-1e6, resting=quiet?1:0, drag, suppress=false
  let activeUntil=started+2000, scrollUntil=0, wakeTimer=0
  const offset={x:0,y:0}, target={x:0,y:0}, gaze={x:0,y:0}
  function layoutText(){
    const text=quiet || decorative?'':notice||statusText[state]
    caption.textContent=text
    caption.style.opacity=text?'1':'0'
    if (!text) return
    const r=btn.getBoundingClientRect()
    const below=r.top<caption.offsetHeight+14
    caption.style.top=below?'100%':'auto'
    caption.style.bottom=below?'auto':'100%'
    const left=bound(r.right-caption.offsetWidth,12,window.innerWidth-caption.offsetWidth-12)
    caption.style.right=(r.right-left-caption.offsetWidth)+'px'
  }
  function silence(){
    currentAudio?.pause()
    currentAudio=null
  }
  function cue(key){
    if (!sound || quiet || document.hidden || !visible) return
    silence()
    const audio=currentAudio=new Audio(sounds[key].href)
    audio.volume=.50
    audio.play().catch(()=>{}) // Browsers may require a user gesture.
  }
  function wake(ms=2400){
    activeUntil=Math.max(activeUntil, performance.now()+ms)
    if (!raf && gfx && visible && !document.hidden && !reduced.matches) refresh()
  }
  function frame(now){
    raf=0
    if (signal.aborted || !gfx || !visible || document.hidden || reduced.matches) return
    if (now < scrollUntil) {
      clearTimeout(wakeTimer)
      wakeTimer=setTimeout(refresh, Math.max(32, scrollUntil-now+16))
      return
    }
    const period=quiet && resting>.999 ? 125 : 1000/30
    if (now-last>=period-1) {
      const dt=Math.min(.15,(now-last)/1000)
      last=now
      gaze.x+=(target.x-gaze.x)*(1-exp(-10*dt))
      gaze.y+=(target.y-gaze.y)*(1-exp(-10*dt))
      resting+=((quiet?1:0)-resting)*(1-exp(-6*dt))
      const happy=quiet?0:bound(1-(now-lastPat)/1280,0,1)
      gfx.draw(motion((now-started)/1000,gaze,resting,state,event,(now-lastEvent)/1000,happy))
      canvas.style.visibility='visible'
      poster.style.visibility='hidden'
    }
    if (state!=='idle' || !!drag || now<activeUntil || (now-lastEvent<3500) || (now-lastPat<1400)) {
      raf=requestAnimationFrame(frame)
    }
  }
  function refresh(){
    cancelAnimationFrame(raf)
    clearTimeout(wakeTimer)
    raf=0
    if (!gfx || reduced.matches) {
      canvas.style.visibility='hidden'
      poster.style.visibility='visible'
    } else if (visible && !document.hidden) {
      last=0
      raf=requestAnimationFrame(frame)
    }
  }
  function resize(){
    const r=btn.getBoundingClientRect()
    if (!r.width) return
    const n=bound(Math.round(Math.max(r.width,r.height)*Math.min(window.devicePixelRatio||1,2)),96,256)
    if (canvas.width!==n || canvas.height!==n) canvas.width=canvas.height=n
    moveTo(offset.x,offset.y)
    wake(600)
  }
  function moveTo(x,y){
    if (decorative || !host.getClientRects().length) return
    const r=host.getBoundingClientRect()
    offset.x=bound(x,8-r.left,window.innerWidth-r.right-8)
    offset.y=bound(y,8-r.top,window.innerHeight-r.bottom-8)
    wrap.style.transform='translate3d('+offset.x+'px,'+offset.y+'px,0)'
    layoutText()
  }
  function center(){ target.x=target.y=0 }
  if (!decorative) {
    listen(document,'scroll',()=>{ scrollUntil=performance.now()+350 },{capture:true,passive:true})
    listen(btn,'pointerenter',()=>wake(3000))
    listen(btn,'focus',()=>wake(3000))
    listen(window,'pointermove',e=>{
      if (quiet || reduced.matches || !visible || e.pointerType==='touch' || drag) return
      const r=btn.getBoundingClientRect()
      const cx=r.left+r.width*.44, cy=r.top+r.height*.45
      if (Math.hypot(e.clientX-cx,e.clientY-cy)>320) return
      target.x=bound((e.clientX-cx)/Math.max(160,innerWidth*.47))
      target.y=bound((e.clientY-cy)/Math.max(145,innerHeight*.55))
      wake(1600)
    })
    listen(window,'blur',center)
    listen(document,'pointerleave',center)
    listen(btn,'pointerdown',e=>{
      if (!e.isPrimary || e.button!==0) return
      wake(3000)
      suppress=false
      const r=btn.getBoundingClientRect()
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,ox:offset.x,oy:offset.y,
        head:e.clientY<r.top+r.height*.65 && e.clientX<r.left+r.width*.77}
      btn.setPointerCapture(e.pointerId)
    })
    listen(btn,'pointermove',e=>{
      if (!drag || e.pointerId!==drag.id) return
      const dx=e.clientX-drag.x,dy=e.clientY-drag.y
      if (Math.hypot(dx,dy)>6) suppress=true
      if (!suppress) return
      if (drag.head) {
        const now=performance.now()
        if (!quiet && now-lastPat>1700) {lastPat=now; cue('pet')}
      } else {
        btn.style.cursor='grabbing'
        moveTo(drag.ox+dx,drag.oy+dy)
      }
    })
    function release(e){
      if (!drag || drag.id!==e.pointerId) return
      drag=null
      btn.style.cursor='pointer'
    }
    for (const name of ['pointerup','pointercancel','lostpointercapture']) listen(btn,name,release)
    listen(btn,'click',e=>{
      if (!suppress || e.detail===0) options.onOpen?.()
      suppress=false
    })
    listen(btn,'keydown',e=>{
      if (e.key==='Home') {e.preventDefault();moveTo(0,0)}
    })
  }
  listen(window,'resize',resize)
  listen(document,'visibilitychange',()=>{ if(document.hidden){silence();center()} refresh() })
  listen(reduced,'change',()=>{refresh();if(!reduced.matches)load()})
  const ro=typeof ResizeObserver!=='undefined'?new ResizeObserver(resize):null
  const io=typeof IntersectionObserver!=='undefined'?new IntersectionObserver(entries=>{
    visible=entries[0].isIntersecting
    if (!visible) silence()
    else load()
    refresh()
  }):null
  ro?.observe(host)
  io?.observe(wrap)
  let loading=false
  async function load(){
    if (loading || gfx || signal.aborted || reduced.matches || !host.getClientRects().length) return
    loading=true
    try {
      const gl=canvas.getContext('webgl2',{alpha:true,antialias:true,powerPreference:'low-power'})
      if (!gl) return
      if (!model) {
        const response=await fetch(modelURL,{signal,credentials:'same-origin'})
        if (!response.ok) return
        model=readModel(await response.arrayBuffer())
      }
      if (signal.aborted || gl.isContextLost()) return
      gfx=renderer(gl,model)
      wake(2000)
      refresh()
    } catch {
      // A missing asset or unsupported GPU leaves the assistant button usable.
      refresh()
    } finally { loading=false }
  }
  listen(canvas,'webglcontextlost',e=>{e.preventDefault();gfx=null;refresh()})
  listen(canvas,'webglcontextrestored',load)
  resize()
  load()
  return {
    setState(next) {
      if (signal.aborted || !Object.hasOwn(statusText,next)) return
      state=next
      layoutText()
      wake(2400)
    },
    notify(kind, text){
      if (signal.aborted || quiet || !visible || document.hidden || !Object.hasOwn(work,kind)) return
      event=kind
      lastEvent=performance.now()
      notice=String(text||work[kind]).trim().slice(0,96)
      layoutText()
      cue(kind)
      wake(3600)
      clearTimeout(timer)
      timer=setTimeout(()=>{notice='';layoutText()},3400)
    },
    setQuiet(value){
      if (signal.aborted || !!value===quiet) return
      silence()
      clearTimeout(timer)
      quiet=!!value
      notice=event=''
      center()
      layoutText()
      wake(1200)
    },
    setSound(value){ sound=!!value;if(!sound)silence() },
    destroy(){
      if (signal.aborted) return
      ac.abort()
      clearTimeout(timer)
      clearTimeout(wakeTimer)
      cancelAnimationFrame(raf)
      ro?.disconnect()
      io?.disconnect()
      silence()
      gfx?.dispose()
      gfx=model=null
      wrap.remove()
    }
  }
}
