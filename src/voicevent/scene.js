// The black hole and the orbiting voices.
//
// The black hole is one WebGL fragment shader: each pixel follows a ray of light that gravity
// bends around the hole, and colours it by the glowing disk it crosses or the stars behind.
// The voices are plain buttons moved over the canvas with the same camera, so they stay
// clickable and readable by screen readers.

const SHADER = (steps) => `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 R;uniform vec2 C;uniform float T;uniform float F;uniform float L;uniform float Z;
float h(vec3 p){p=fract(p*vec3(.1031,.11369,.13787));p+=dot(p,p.yzx+19.19);return fract((p.x+p.y)*p.z);}
float n(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x),mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x),f.y),
mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x),mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x),f.y),f.z);}
vec3 sky(vec3 d){
 vec3 c=vec3(0.);
 vec3 q=d*110.;vec3 id=floor(q);float s=h(id);
 if(s>.986){vec3 f=fract(q)-.5;c+=smoothstep(.3,0.,length(f))*(s-.986)*90.*mix(vec3(.75,.85,1.),vec3(1.,.88,.9),h(id+3.));}
 q=d*260.;id=floor(q);s=h(id);
 if(s>.992){vec3 f=fract(q)-.5;c+=smoothstep(.3,0.,length(f))*(s-.992)*60.*vec3(.8,.85,1.);}
 float m=n(d*2.2)*.65+n(d*5.)*.35;
 c+=vec3(.04,.06,.16)*pow(m,3.)*2.+vec3(.14,.03,.09)*pow(n(d*3.1+7.),5.)*1.4;
 return c;
}
vec4 disk(vec3 p,vec3 rd){
 float r=length(p.xz);
 float t=clamp((r-3.)/7.,0.,1.);
 float w=T*5.*pow(r,-1.5);
 float cs=cos(w),sn=sin(w);
 vec2 q=mat2(cs,-sn,sn,cs)*p.xz;
 float tex=n(vec3(q*1.3,r*1.5))*.6+n(vec3(q*3.2,r*4.))*.4;
 tex=pow(tex,1.6)*1.8;
 vec3 col=mix(vec3(1.),vec3(.62,.75,1.),smoothstep(0.,.18,t));
 col=mix(col,vec3(.22,.3,.95),smoothstep(.18,.55,t));
 col=mix(col,vec3(.12,.05,.35),smoothstep(.55,1.,t));
 float edge=smoothstep(3.,3.4,r)*smoothstep(10.,7.,r);
 vec3 vd=normalize(vec3(-p.z,0.,p.x));
 float dop=1.+.55*dot(vd,-rd);
 float I=(pow(1.-t,2.)*3.+.08)*pow(dop,3.)*(1.+L*1.6+F*2.5);
 return vec4(col*I*tex,clamp(tex*edge,0.,1.)*.92);
}
void main(){
 vec2 uv=(gl_FragCoord.xy-.5*R)/R.y;uv.y-=.07;
 vec3 ro=vec3(sin(C.x)*cos(C.y),sin(C.y),-cos(C.x)*cos(C.y))*14.;
 vec3 fw=normalize(-ro),rt=normalize(cross(vec3(0.,1.,0.),fw)),up=cross(fw,rt);
 vec3 v=normalize(fw*1.6+(rt*uv.x+up*uv.y)*1.1*Z);
 vec3 p=ro;
 vec3 hv=cross(p,v);float h2=dot(hv,hv);
 vec3 col=vec3(0.);float ac=0.;float rm=99.;bool hit=false;
 for(int i=0;i<${steps};i++){
  float r=length(p);
  float dt=clamp(.09*r,.025,.7);
  vec3 pn=p+v*dt;
  v+=-1.5*h2*p/pow(r,5.)*dt;
  if(p.y*pn.y<0.){vec3 q=mix(p,pn,p.y/(p.y-pn.y));float rq=length(q.xz);
   if(rq>3.&&rq<10.){vec4 d=disk(q,normalize(v));col+=(1.-ac)*d.rgb*d.a;ac+=(1.-ac)*d.a;}}
  p=pn;r=length(p);rm=min(rm,r);
  if(r<1.){hit=true;break;}
  if(r>45.||ac>.985)break;
 }
 if(!hit)col+=(1.-ac)*sky(normalize(v));
 col+=(1.-ac)*vec3(.55,.7,1.)*exp(-abs(rm-1.6)*9.)*.35;
 col+=F*vec3(1.,.92,.98)*exp(-length(uv)*3.)*2.;
 col=1.-exp(-col*1.05);
 gl_FragColor=vec4(pow(col,vec3(.9)),1.);
}`

const LIFT = 0.07 // the hole sits a little above the middle, clear of the controls
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a) => {
  const l = Math.hypot(...a)
  return [a[0] / l, a[1] / l, a[2] / l]
}
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)

export function createScene({ canvas, layer, onOrbClick }) {
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  let still = motionQuery?.matches ?? false
  let scale = coarse ? 0.42 : 0.62
  let W = window.innerWidth
  let H = window.innerHeight
  let Zf = 1
  const cam = { x: 0, y: 0.17 }
  const camTarget = { x: 0, y: 0.17 }
  let flash = 0
  let level = 0
  let dirty = true
  let clock = 0
  let running = true
  let frameId = 0
  let catchable = false

  // ---------- WebGL ----------
  let gl = null
  const U = {}
  try {
    if (!('WebGLRenderingContext' in window)) throw new Error('no WebGL')
    gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' })
    if (!gl) throw new Error('no WebGL')
    const compile = (type, source) => {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader))
      return shader
    }
    const program = gl.createProgram()
    gl.attachShader(program, compile(gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'))
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, SHADER(coarse ? 100 : 150)))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const position = gl.getAttribLocation(program, 'a')
    gl.enableVertexAttribArray(position)
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
    for (const name of ['R', 'C', 'T', 'F', 'L', 'Z']) U[name] = gl.getUniformLocation(program, name)
  } catch {
    gl = null
  }

  function resize() {
    W = window.innerWidth
    H = window.innerHeight
    Zf = W / H < 1.3 ? 1.3 / (W / H) : 1
    canvas.width = Math.max(2, Math.round(W * scale))
    canvas.height = Math.max(2, Math.round(H * scale))
    if (gl) gl.viewport(0, 0, canvas.width, canvas.height)
    dirty = true
  }

  function draw(time) {
    if (!gl) return
    gl.uniform2f(U.R, canvas.width, canvas.height)
    gl.uniform2f(U.C, cam.x, cam.y)
    gl.uniform1f(U.T, time)
    gl.uniform1f(U.F, flash)
    gl.uniform1f(U.L, level)
    gl.uniform1f(U.Z, Zf)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  // ---------- Camera (the same maths as the shader) ----------
  function basis() {
    const ro = [Math.sin(cam.x) * Math.cos(cam.y) * 14, Math.sin(cam.y) * 14, -Math.cos(cam.x) * Math.cos(cam.y) * 14]
    const fw = norm([-ro[0], -ro[1], -ro[2]])
    const rt = norm(cross([0, 1, 0], fw))
    return { ro, fw, rt, up: cross(fw, rt) }
  }
  function project(P, B) {
    const d = sub(P, B.ro)
    const z = dot(d, B.fw)
    const k = 1.6 / (1.1 * Zf)
    return { x: W / 2 + (dot(d, B.rt) / z) * k * H, y: H / 2 - ((dot(d, B.up) / z) * k + LIFT) * H, z }
  }
  const centre = () => ({ x: W / 2, y: H / 2 - LIFT * H })

  // ---------- Orbiting voices ----------
  const bodies = new Map() // id -> body
  let slot = 0

  function place(el, x, y, s, extra = '') {
    el.style.width = el.style.height = `${s}px`
    el.style.transform = `translate(${x - s / 2}px, ${y - s / 2}px) ${extra}`
  }

  function orbitPosition(b, B) {
    const a = b.phase + b.speed * clock
    const q = project([Math.cos(a) * b.radius, Math.sin(a) * b.radius * b.tilt + b.lift, Math.sin(a) * b.radius], B)
    const c = centre()
    const shadow = (2.7 / 14) * (1.6 / (1.1 * Zf)) * H
    const behind = q.z > 14
    const hidden = behind && Math.hypot(q.x - c.x, q.y - c.y) < shadow
    return { x: q.x, y: q.y, z: q.z, s: ((b.mine ? 30 : 26) * 14) / q.z, o: hidden ? 0 : behind ? 0.6 : 1 }
  }

  function addBody(id, { mine, label }) {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = `vv-orb${mine ? ' vv-orb--mine' : ''}`
    el.setAttribute('aria-label', label)
    el.addEventListener('click', () => onOrbClick?.(id))
    layer.appendChild(el)
    const i = slot++
    const radius = 6.2 + (i % 4) * 0.9
    const body = {
      id, el, mine, free: false, pos: { x: W / 2, y: H / 2, s: 20 },
      radius, tilt: (i % 2 ? 1 : -1) * (0.12 + 0.07 * (i % 3)), phase: i * 2.4 + Math.random() * 0.6,
      speed: 0.22 * (6.2 / radius) ** 1.5, lift: ((i % 3) - 1) * 0.35,
    }
    bodies.set(id, body)
    return body
  }

  // Keeps the orbiting orbs in step with the list: adds new ones, removes ones that are gone.
  function setVoices(list) {
    const ids = new Set(list.map((v) => v.id))
    for (const [id, body] of bodies) {
      if (!ids.has(id) && !body.free) {
        body.el.remove()
        bodies.delete(id)
      }
    }
    for (const voice of list) {
      const body = bodies.get(voice.id) ?? addBody(voice.id, voice)
      body.el.setAttribute('aria-label', voice.label)
    }
  }

  // ---------- Flights: throws, catches and things falling in ----------
  const flights = []
  function fly(el, from, to, duration, kind, done) {
    if (still) {
      done?.()
      return
    }
    flights.push({ el, from, to, duration, kind, done, start: performance.now(), last: null })
  }

  function stepFlights(now) {
    for (let i = flights.length - 1; i >= 0; i--) {
      const f = flights[i]
      const t = Math.min(1, (now - f.start) / f.duration)
      if (f.kind === 'spiral') {
        const c = centre()
        const squash = 0.32
        if (!f.polar) {
          const dx = f.from.x - c.x
          const dy = (f.from.y - c.y) / squash
          f.polar = { r: Math.hypot(dx, dy), a: Math.atan2(dy, dx) }
        }
        const a = f.polar.a + t * 9
        const r = f.polar.r * (1 - t) ** 1.6
        const x = c.x + Math.cos(a) * r
        const y = c.y + Math.sin(a) * r * squash
        const angle = f.last ? Math.atan2(y - f.last.y, x - f.last.x) : 0
        f.last = { x, y }
        const s = Math.max(2, f.from.s * (1 - t) ** 0.7)
        place(f.el, x, y, s, `rotate(${angle}rad) scale(${1 + 4 * t ** 3}, ${1 / (1 + 2 * t)})`)
        f.el.style.opacity = t > 0.9 ? (1 - t) * 10 : 1
        f.el.style.filter = `brightness(${1 + t * 1.5})`
      } else {
        const to = typeof f.to === 'function' ? f.to() : f.to
        const e = ease(t)
        const x = f.from.x + (to.x - f.from.x) * e
        const y = f.from.y + (to.y - f.from.y) * e - Math.sin(Math.PI * t) * 90
        place(f.el, x, y, f.from.s + (to.s - f.from.s) * e)
        if (f.kind === 'fade') f.el.style.opacity = 1 - t
      }
      if (t >= 1) {
        flights.splice(i, 1)
        f.done?.()
      }
    }
  }

  const rectCentre = (rect, s) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, s })

  function tempOrb(mine, from) {
    const el = document.createElement('span')
    el.className = `vv-orb${mine ? ' vv-orb--mine' : ''}`
    el.setAttribute('aria-hidden', 'true')
    layer.appendChild(el)
    place(el, from.x, from.y, from.s)
    return el
  }

  function swallowEl(el, from, done) {
    fly(el, from, null, 2300, 'spiral', () => {
      el.remove()
      flash = 1.4
      dirty = true
      done?.()
    })
  }

  // ---------- Main loop ----------
  let last = performance.now()
  let spent = 0
  let frames = 0
  function frame(now) {
    if (!running) return
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    if (!still) {
      clock += dt
      cam.x += (camTarget.x - cam.x) * 0.04
      cam.y += (camTarget.y - cam.y) * 0.04
    }
    flash *= 0.12 ** dt
    if (flash < 0.01) flash = 0

    const B = basis()
    for (const body of bodies.values()) {
      if (body.free) continue
      const q = orbitPosition(body, B)
      body.pos = q
      place(body.el, q.x, q.y, q.s)
      body.el.style.opacity = q.o
      body.el.style.zIndex = q.z > 14 ? 0 : 2
      const tab = q.o === 0 || (!catchable && !body.mine) ? -1 : 0
      if (body.el.tabIndex !== tab) body.el.tabIndex = tab
    }
    stepFlights(now)

    if (!still || dirty || flash > 0) {
      const t0 = performance.now()
      draw(still ? 12 : clock)
      dirty = false
      // Too slow on this device? Draw fewer pixels.
      spent += performance.now() - t0 + dt * 1000
      if (++frames === 90) {
        if (spent / frames > 30 && scale > 0.3) {
          scale *= 0.8
          resize()
        }
        spent = 0
        frames = 0
      }
    }
    frameId = requestAnimationFrame(frame)
  }

  // ---------- Events ----------
  const onResize = () => resize()
  const onPointer = (event) => {
    if (still || event.pointerType === 'touch') return
    camTarget.x = (event.clientX / W - 0.5) * 0.45
    camTarget.y = Math.min(0.3, Math.max(0.07, 0.17 - (event.clientY / H - 0.5) * 0.14))
  }
  // Stop drawing while the tab is hidden: no battery spent on a black hole nobody sees.
  const onVisibility = () => {
    cancelAnimationFrame(frameId)
    running = !document.hidden
    if (running) {
      last = performance.now()
      frameId = requestAnimationFrame(frame)
    }
  }
  const onMotion = (event) => {
    still = event.matches
    dirty = true
  }
  window.addEventListener('resize', onResize)
  window.addEventListener('pointermove', onPointer)
  document.addEventListener('visibilitychange', onVisibility)
  motionQuery?.addEventListener?.('change', onMotion)

  resize()
  frameId = requestAnimationFrame(frame)

  return {
    webgl: gl !== null,
    setVoices,
    // Strangers' orbs can only be caught (and focused) in Catch mode; your own always open My orbs.
    setCatchable: (value) => {
      catchable = value
    },
    setLevel: (value) => {
      level = value
    },
    // A caught orb leaves its orbit and flies to `target()`.
    catchOrb(id, target) {
      const body = bodies.get(id)
      if (!body) return
      body.free = true
      body.el.style.opacity = 1
      const settle = () => {
        const t = target()
        place(body.el, t.x, t.y, t.s)
      }
      fly(body.el, { ...body.pos }, target, 900, 'arc', settle)
    },
    // Keeps a caught orb in place when the window changes size.
    holdOrb(id, target) {
      const body = bodies.get(id)
      if (body?.free) {
        const t = target()
        place(body.el, t.x, t.y, t.s)
      }
    },
    releaseOrb(id) {
      const body = bodies.get(id)
      if (!body) return
      const from = rectCentre(body.el.getBoundingClientRect(), body.el.offsetWidth || 96)
      fly(body.el, from, () => orbitPosition(body, basis()), 1200, 'arc', () => {
        body.free = false
      })
    },
    // The orb falls into the black hole and is gone.
    swallowOrb(id, done) {
      const body = bodies.get(id)
      if (!body) {
        done?.()
        return
      }
      bodies.delete(id)
      const from = rectCentre(body.el.getBoundingClientRect(), body.el.offsetWidth || body.pos.s)
      swallowEl(body.el, from, done)
    },
    // A new recording, never uploaded, falls in from where the button is.
    swallowFrom(rect, done) {
      const from = rectCentre(rect, 44)
      swallowEl(tempOrb(true, from), from, done)
    },
    // A freshly sent scream flies from the button up into its orbit.
    launchToOrbit(id, rect) {
      const body = bodies.get(id)
      if (!body) return
      body.free = true
      const from = rectCentre(rect, 44)
      place(body.el, from.x, from.y, 44)
      fly(body.el, from, () => orbitPosition(body, basis()), 1600, 'arc', () => {
        body.free = false
      })
      if (still) body.free = false
    },
    // A small reply orb flies off to the stranger and fades.
    throwSmall(rect) {
      const from = rectCentre(rect, 30)
      const el = tempOrb(true, from)
      const c = centre()
      fly(el, from, { x: c.x + (Math.random() - 0.5) * W * 0.5, y: c.y - H * 0.18, s: 8 }, 1400, 'fade', () => el.remove())
      if (still) el.remove()
    },
    destroy() {
      running = false
      cancelAnimationFrame(frameId)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('pointermove', onPointer)
      document.removeEventListener('visibilitychange', onVisibility)
      motionQuery?.removeEventListener?.('change', onMotion)
      layer.replaceChildren()
    },
  }
}
