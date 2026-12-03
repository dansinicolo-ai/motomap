/* Apertura 3D: volo di camera sul centro di Milano costruito dai dati veri dell'app
   (strade OSM, perimetro di Area C, edifici quando disponibili). Le strade si accendono
   dal Duomo verso l'esterno, gli edifici salgono al passaggio dell'onda, poi la camera
   si raddrizza e atterra esattamente sulla vista iniziale della mappa.
   WebGL 1, nessuna libreria, nessuna risorsa esterna. Dopo l'apertura il contesto
   grafico viene liberato: in navigazione non resta nulla in esecuzione. */

export interface Intro { setProgress(p: number): void; done(ready?: Promise<unknown>): Promise<void>; fail(msg: string): void }
export interface IntroView { center: [number, number]; zoom: number }

const SEEN_KEY = 'motomap.introSeen';
const BG = [9 / 255, 10 / 255, 12 / 255];

/* ---------- shader ---------- */
const ROAD_VS = `attribute vec2 aA;attribute vec2 aB;attribute vec3 aSEC;
uniform mat4 uM;uniform vec2 uD;uniform float uW[5];
varying float vDist;varying float vSide;varying float vCls;varying vec3 vP;
void main(){
  vec2 d=aB-aA;float l=max(length(d),.001);vec2 dir=d/l;vec2 n=vec2(-dir.y,dir.x);
  int c=int(aSEC.z+.5);float w=uW[0];
  if(c==1)w=uW[1];else if(c==2)w=uW[2];else if(c==3)w=uW[3];else if(c==4)w=uW[4];
  vec2 p=mix(aA,aB,aSEC.y)+n*aSEC.x*w*.5+dir*(aSEC.y*2.-1.)*w*.35;
  vDist=length(mix(aA,aB,aSEC.y)-uD);vSide=aSEC.x;vCls=aSEC.z;vP=vec3(p,.3);
  gl_Position=uM*vec4(vP,1.);
}`;
const ROAD_FS = `precision highp float;
uniform float uWave;uniform vec3 uEye;uniform vec2 uFog;uniform float uSettle;
varying float vDist;varying float vSide;varying float vCls;varying vec3 vP;
void main(){
  vec3 lit=vec3(.353,.384,.42);
  if(vCls>.5)lit=vec3(.278,.306,.337);
  if(vCls>1.5)lit=vec3(.231,.255,.282);
  if(vCls>2.5)lit=vec3(.165,.184,.208);
  if(vCls>3.5)lit=vec3(.141,.157,.176);
  vec3 dim=vec3(.075,.082,.094);
  float on=smoothstep(uWave,uWave-160.,vDist);
  float front=exp(-pow((uWave-vDist)/170.,2.))*on*(1.-uSettle);
  vec3 col=mix(dim,lit,on)+vec3(.773,.122,.196)*front*1.15;
  float a=smoothstep(1.,.6,abs(vSide));
  float f=smoothstep(uFog.x,uFog.y,distance(vP,uEye));
  gl_FragColor=vec4(mix(col,vec3(${BG.join(',')}),f),a);
}`;
const BLD_VS = `attribute vec4 aP;uniform mat4 uM;uniform float uWave;uniform float uFlat;
varying vec3 vP;varying float vW;
void main(){
  float r=clamp((uWave-aP.w)/420.,0.,1.);r=r*r*(3.-2.*r);
  vP=vec3(aP.x,aP.y,aP.z*.1*r*(1.-uFlat));vW=aP.w;
  gl_Position=uM*vec4(vP,1.);
}`;
const BLD_FS = `#extension GL_OES_standard_derivatives : enable
precision highp float;
uniform float uWave;uniform vec3 uEye;uniform vec2 uFog;uniform float uSettle;
varying vec3 vP;varying float vW;
void main(){
  vec3 n=normalize(cross(dFdx(vP),dFdy(vP)));
  float l=.35+.65*max(dot(n,normalize(vec3(-.45,.55,.7))),0.);
  vec3 col=n.z>.8?vec3(.165,.184,.204):mix(vec3(.071,.078,.09),vec3(.29,.318,.345),l);
  float front=exp(-pow((uWave-vW)/220.,2.))*(1.-uSettle);
  col+=vec3(.773,.122,.196)*front*.6*(1.-n.z*.4);
  float f=smoothstep(uFog.x,uFog.y,distance(vP,uEye));
  gl_FragColor=vec4(mix(col,vec3(${BG.join(',')}),f),1.);
}`;
const WALL_VS = `attribute vec3 aP;uniform mat4 uM;uniform float uH;varying float vT;
void main(){vT=aP.z;gl_Position=uM*vec4(aP.xy,aP.z*uH+.4,1.);}`;
const WALL_FS = `precision highp float;uniform float uA;varying float vT;
void main(){vec3 c=mix(vec3(.773,.122,.196),vec3(.361,.063,.094),vT);
gl_FragColor=vec4(c,(1.-vT)*(1.-vT)*.7*uA);}`;

/* ---------- matematica minima ---------- */
type M4 = Float32Array;
function persp(fovy: number, asp: number, n: number, f: number): M4 {
  const t = 1 / Math.tan(fovy / 2), m = new Float32Array(16);
  m[0] = t / asp; m[5] = t; m[10] = (f + n) / (n - f); m[11] = -1; m[14] = 2 * f * n / (n - f); return m;
}
function lookAt(e: number[], c: number[], up: number[]): M4 {
  const z = norm([e[0] - c[0], e[1] - c[1], e[2] - c[2]]), x = norm(cross(up, z)), y = cross(z, x);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, e), -dot(y, e), -dot(z, e), 1]);
}
function mul(a: M4, b: M4): M4 {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k]; o[i * 4 + j] = s; }
  return o;
}
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: number[]) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const ease = (x: number) => { x = clamp01(x); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const seg = (u: number, a: number, b: number) => clamp01((u - a) / (b - a));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

export function startIntro(root: HTMLElement, base: string, view: IntroView): Intro {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let seen = false;
  try { seen = localStorage.getItem(SEEN_KEY) === '1'; localStorage.setItem(SEEN_KEY, '1'); } catch { /* facoltativo */ }
  const DUR = seen ? 2600 : 4400;              // la seconda volta è più breve: si apre per guidare
  const canvas = root.querySelector('canvas') as HTMLCanvasElement;
  const bar = root.querySelector<HTMLElement>('.intro-bar i');
  const t0 = performance.now();
  let clock = 0, last = t0, speed = 1, raf = 0, stopped = false, sceneReady = false, finished: () => void = () => {};
  const finishedP = new Promise<void>(r => (finished = r));
  root.classList.toggle('short', seen);

  const gl = canvas.getContext('webgl', { antialias: true, alpha: false, powerPreference: 'default' });
  const uintExt = gl?.getExtension('OES_element_index_uint');
  const derivExt = gl?.getExtension('OES_standard_derivatives');

  // tocco = salta (accelera fino alla fine, senza tagli bruschi)
  const skip = () => { speed = 5; };
  root.addEventListener('pointerdown', skip);

  if (!gl || reduce) { root.classList.add('no-gl'); sceneReady = true; finished(); }
  else {
    fetch(new URL('data/intro-milano.bin', base)).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer(); })
      .then(buf => { build(gl, buf); sceneReady = true; requestAnimationFrame(() => root.classList.add('scene')); last = performance.now(); raf = requestAnimationFrame(frame); })
      .catch(() => { root.classList.add('no-gl'); sceneReady = true; finished(); });
  }
  requestAnimationFrame(() => root.classList.add('in'));

  /* ---------- scena ---------- */
  let draw: (u: number) => void = () => {};
  function prog(g: WebGLRenderingContext, vs: string, fs: string) {
    const p = g.createProgram()!;
    for (const [t, s] of [[g.VERTEX_SHADER, vs], [g.FRAGMENT_SHADER, fs]] as const) { const sh = g.createShader(t)!; g.shaderSource(sh, s); g.compileShader(sh); g.attachShader(p, sh); }
    g.linkProgram(p);
    if (!g.getProgramParameter(p, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(p) ?? 'shader');
    return p;
  }
  function build(g: WebGLRenderingContext, buf: ArrayBuffer) {
    const h = new Uint32Array(buf, 0, 8);
    if (h[0] !== 0x4D4D3344) throw new Error('formato');
    const [, nSeg, nRing, nBV, nBI] = h;
    let o = 32;
    const segs = new Int16Array(buf, o, nSeg * 4); o += nSeg * 8;
    const cls = new Uint8Array(buf, o, nSeg); o += nSeg + (nSeg % 2);
    const ring = new Int16Array(buf, o, nRing * 2); o += nRing * 4;
    const bv = new Int16Array(buf, o, nBV * 4); o += nBV * 8; o += (4 - (o % 4)) % 4;
    const bi = new Uint32Array(buf, o, nBI);

    // strade: 6 vertici per segmento [ax ay bx by side end cls]
    const corners = [[-1, 0], [1, 0], [1, 1], [-1, 0], [1, 1], [-1, 1]];
    const rv = new Float32Array(nSeg * 6 * 7);
    let k = 0;
    for (let i = 0; i < nSeg; i++) for (const [s, e] of corners) { rv.set([segs[i * 4], segs[i * 4 + 1], segs[i * 4 + 2], segs[i * 4 + 3], s, e, cls[i]], k); k += 7; }
    const roadP = prog(g, ROAD_VS, ROAD_FS);
    const roadB = g.createBuffer(); g.bindBuffer(g.ARRAY_BUFFER, roadB); g.bufferData(g.ARRAY_BUFFER, rv, g.STATIC_DRAW);

    let bldP: WebGLProgram | null = null, bldVB: WebGLBuffer | null = null, bldIB: WebGLBuffer | null = null;
    if (nBV && uintExt && derivExt) {
      bldP = prog(g, BLD_VS, BLD_FS);
      bldVB = g.createBuffer(); g.bindBuffer(g.ARRAY_BUFFER, bldVB); g.bufferData(g.ARRAY_BUFFER, bv, g.STATIC_DRAW);
      bldIB = g.createBuffer(); g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, bldIB); g.bufferData(g.ELEMENT_ARRAY_BUFFER, bi, g.STATIC_DRAW);
    }
    const wv = new Float32Array((nRing + 1) * 6);
    for (let i = 0; i <= nRing; i++) { const j = i % nRing; wv.set([ring[j * 2], ring[j * 2 + 1], 0, ring[j * 2], ring[j * 2 + 1], 1], i * 6); }
    const wallP = prog(g, WALL_VS, WALL_FS);
    const wallB = g.createBuffer(); g.bindBuffer(g.ARRAY_BUFFER, wallB); g.bufferData(g.ARRAY_BUFFER, wv, g.STATIC_DRAW);

    // geometria in metri dal centro mappa: Duomo e vista finale
    const KX = 111320 * Math.cos(45.4655 * Math.PI / 180), KY = 110574;
    const duomo = [(9.19199 - 9.19) * KX, (45.46416 - 45.4655) * KY];
    const target = [(view.center[1] - 9.19) * KX, (view.center[0] - 45.4655) * KY];
    const FOV = 2 * Math.atan(0.75);              // 36,87°: lo stesso di MapLibre, così l'atterraggio coincide

    const resize = () => { const dpr = Math.min(devicePixelRatio || 1, 1.75); canvas.width = Math.round(innerWidth * dpr); canvas.height = Math.round(innerHeight * dpr); g.viewport(0, 0, canvas.width, canvas.height); };
    resize(); addEventListener('resize', resize);
    const loc = (p: WebGLProgram, n: string) => g.getUniformLocation(p, n);

    draw = (u: number) => {
      const W = innerWidth, H = innerHeight;
      // vista finale = mappa (zoom MapLibre, tile 512 px)
      const mpp = 40075016.686 * Math.cos(view.center[0] * Math.PI / 180) / (512 * Math.pow(2, view.zoom));
      const finalDist = 1.5 * H * mpp;
      const c = ease(seg(u, 0, 1));
      const pitch = lerp(70, 0, ease(seg(u, .14, .96))) * Math.PI / 180;
      const bearing = lerp(-38, 0, ease(seg(u, 0, .96))) * Math.PI / 180;
      const dist = lerp(820, finalDist, ease(seg(u, .06, .97)));
      const tx = lerp(duomo[0], target[0], c), ty = lerp(duomo[1], target[1], c);
      const fx = Math.sin(bearing), fy = Math.cos(bearing);
      const eye = [tx - fx * dist * Math.sin(pitch), ty - fy * dist * Math.sin(pitch), dist * Math.cos(pitch)];
      const up = [fx * Math.cos(pitch), fy * Math.cos(pitch), Math.sin(pitch)];
      const M = mul(persp(FOV, W / H, Math.max(2, dist * .02), dist * 6 + 6000), lookAt(eye, [tx, ty, 0], up));
      const wave = lerp(0, 3600, ease(seg(u, .04, .78)));
      const settle = seg(u, .8, 1);
      const fog: [number, number] = [dist * 1.1 + 400, dist * 2.6 + 2200];
      const wallH = 110 * Math.sin(Math.PI * seg(u, .22, .9)), wallA = 1 - seg(u, .85, 1);

      g.clearColor(BG[0], BG[1], BG[2], 1); g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
      g.enable(g.DEPTH_TEST); g.depthFunc(g.LEQUAL);
      g.enable(g.BLEND); g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);

      // strade
      g.useProgram(roadP);
      g.bindBuffer(g.ARRAY_BUFFER, roadB);
      const aA = g.getAttribLocation(roadP, 'aA'), aB = g.getAttribLocation(roadP, 'aB'), aS = g.getAttribLocation(roadP, 'aSEC');
      g.enableVertexAttribArray(aA); g.vertexAttribPointer(aA, 2, g.FLOAT, false, 28, 0);
      g.enableVertexAttribArray(aB); g.vertexAttribPointer(aB, 2, g.FLOAT, false, 28, 8);
      g.enableVertexAttribArray(aS); g.vertexAttribPointer(aS, 3, g.FLOAT, false, 28, 16);
      g.uniformMatrix4fv(loc(roadP, 'uM'), false, M); g.uniform2f(loc(roadP, 'uD'), duomo[0], duomo[1]);
      // larghezze: ampie da vicino, tornano a quelle della mappa all'atterraggio
      const px = Math.max(mpp, dist / (1.5 * H));
      g.uniform1fv(loc(roadP, 'uW[0]'), [3.6 * px + 6, 3 * px + 4, 2.4 * px + 3, 1.6 * px + 2, 1.2 * px + 1]);
      g.uniform1f(loc(roadP, 'uWave'), wave); g.uniform3f(loc(roadP, 'uEye'), eye[0], eye[1], eye[2]);
      g.uniform2f(loc(roadP, 'uFog'), fog[0], fog[1]); g.uniform1f(loc(roadP, 'uSettle'), settle);
      g.depthMask(false);
      g.drawArrays(g.TRIANGLES, 0, nSeg * 6);
      g.depthMask(true);
      [aA, aB, aS].forEach(a => g.disableVertexAttribArray(a));

      // edifici
      if (bldP && bldVB && bldIB) {
        g.useProgram(bldP);
        g.bindBuffer(g.ARRAY_BUFFER, bldVB); g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, bldIB);
        const aP = g.getAttribLocation(bldP, 'aP'); g.enableVertexAttribArray(aP); g.vertexAttribPointer(aP, 4, g.SHORT, false, 8, 0);
        g.uniformMatrix4fv(loc(bldP, 'uM'), false, M); g.uniform1f(loc(bldP, 'uWave'), wave);
        g.uniform1f(loc(bldP, 'uFlat'), ease(seg(u, .82, 1)));
        g.uniform3f(loc(bldP, 'uEye'), eye[0], eye[1], eye[2]); g.uniform2f(loc(bldP, 'uFog'), fog[0], fog[1]); g.uniform1f(loc(bldP, 'uSettle'), settle);
        g.drawElements(g.TRIANGLES, nBI, g.UNSIGNED_INT, 0);
        g.disableVertexAttribArray(aP);
      }

      // perimetro di Area C: un velo che sale e scende
      if (nRing && wallA > 0) {
        g.useProgram(wallP); g.bindBuffer(g.ARRAY_BUFFER, wallB);
        const aW = g.getAttribLocation(wallP, 'aP'); g.enableVertexAttribArray(aW); g.vertexAttribPointer(aW, 3, g.FLOAT, false, 12, 0);
        g.uniformMatrix4fv(loc(wallP, 'uM'), false, M); g.uniform1f(loc(wallP, 'uH'), Math.max(wallH, 0.01)); g.uniform1f(loc(wallP, 'uA'), wallA);
        g.depthMask(false); g.drawArrays(g.TRIANGLE_STRIP, 0, (nRing + 1) * 2); g.depthMask(true);
        g.disableVertexAttribArray(aW);
      }
    };
  }

  // ?introFrame=0.4 blocca l'animazione su un fotogramma (per revisionare il design)
  const freeze = parseFloat(new URLSearchParams(location.search).get('introFrame') ?? '');
  function frame(now: number) {
    if (stopped) return;
    clock += (now - last) * speed; last = now;
    if (Number.isFinite(freeze)) { draw(freeze); root.classList.toggle('late', freeze > .55); return; }
    const u = Math.min(1, clock / DUR);
    draw(u);
    root.classList.toggle('late', u > .55);
    if (u >= 1) { finished(); return; }
    raf = requestAnimationFrame(frame);
  }

  function teardown() {
    stopped = true; cancelAnimationFrame(raf);
    root.removeEventListener('pointerdown', skip);
    root.hidden = true;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }

  return {
    setProgress(p) { if (bar) bar.style.transform = `scaleX(${Math.max(0.04, Math.min(1, p))})`; },
    fail(msg) { teardown(); root.hidden = false; root.classList.add('error'); const p = root.querySelector('.intro-sub'); if (p) p.textContent = msg; },
    async done(ready) {
      this.setProgress(1);
      if (reduce) { await ready; teardown(); return; }
      await finishedP;                                  // la camera è atterrata sulla vista della mappa
      if (ready) await Promise.race([ready, new Promise(r => setTimeout(r, 2500))]);
      root.classList.add('out');                         // dissolvenza sulla mappa vera, allineata
      await new Promise(r => setTimeout(r, 450));
      teardown();
    },
  };
}
