/* Schermata d'apertura: scie di luce rosse in WebGL (una sola shader a schermo intero),
   nessuna risorsa esterna. Si ferma appena l'app è pronta, così non consuma batteria. */

const VERT = `attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`;
const FRAG = `precision highp float;
uniform vec2 r;uniform float t;uniform vec2 m;uniform float k;
float h1(float n){return fract(sin(n*91.345)*47453.21);}
void main(){
  vec2 uv=(gl_FragCoord.xy-.5*r)/r.y;
  uv-=m*.12;
  uv.y+=.08;
  float a=atan(uv.y,uv.x),d=length(uv);
  float N=44.;
  float ang=(a/6.28318+.5)*N;
  float id=floor(ang),f=fract(ang);
  float h=h1(id);
  float z=.35/(d+.002);
  float speed=(1.2+h*2.2)*(1.+k*3.);
  float seg=fract(z*(.18+h*.25)-t*speed*.25+h*7.);
  float dash=smoothstep(.55,.95,seg)*smoothstep(1.,.96,seg);
  float line=exp(-pow((f-.5)*(10.+h*18.),2.));
  float fade=smoothstep(.03,.5,d)*smoothstep(1.6,.6,d);
  float s=line*dash*fade*(.35+h*.9);
  // scie sobrie: crimson e racing red, nessun nucleo bianco, nessun bagliore
  vec3 col=mix(vec3(.557,.090,.145),vec3(.773,.122,.196),h)*s*1.1;
  col+=vec3(.36,.063,.094)*exp(-d*3.2)*.22;
  col+=vec3(.035,.039,.047);
  float g=fract(sin(dot(gl_FragCoord.xy+t,vec2(12.9898,78.233)))*43758.5453);
  col+=(g-.5)*.02;
  col*=smoothstep(1.35,.25,length((gl_FragCoord.xy/r-.5)*vec2(1.2,1.)));
  gl_FragColor=vec4(col,1.);
}`;

export interface Intro { setProgress(p: number): void; done(): Promise<void>; fail(msg: string): void }

export function startIntro(root: HTMLElement): Intro {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canvas = root.querySelector('canvas') as HTMLCanvasElement;
  const bar = root.querySelector<HTMLElement>('.intro-bar i');
  const t0 = performance.now();
  let raf = 0, boost = 0, stopped = false;
  const mouse = [0, 0], target = [0, 0];

  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
  let draw: (now: number) => void = () => {};
  if (gl) {
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog);
    if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      const u = (n: string) => gl.getUniformLocation(prog, n);
      const ur = u('r'), ut = u('t'), um = u('m'), uk = u('k');
      const resize = () => { const dpr = Math.min(devicePixelRatio || 1, 1.5); canvas.width = Math.round(innerWidth * dpr); canvas.height = Math.round(innerHeight * dpr); gl.viewport(0, 0, canvas.width, canvas.height); };
      resize(); addEventListener('resize', resize);
      draw = now => {
        mouse[0] += (target[0] - mouse[0]) * 0.06; mouse[1] += (target[1] - mouse[1]) * 0.06;
        gl.uniform2f(ur, canvas.width, canvas.height); gl.uniform1f(ut, (now - t0) / 1000); gl.uniform2f(um, mouse[0], mouse[1]); gl.uniform1f(uk, boost);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      };
    } else root.classList.add('no-gl');
  } else root.classList.add('no-gl');

  const move = (x: number, y: number) => { target[0] = x / innerWidth - 0.5; target[1] = 0.5 - y / innerHeight; };
  const onPointer = (e: PointerEvent) => move(e.clientX, e.clientY);
  root.addEventListener('pointermove', onPointer);

  const loop = (now: number) => { if (stopped) return; draw(now); raf = requestAnimationFrame(loop); };
  if (reduce) draw(t0 + 1500); else raf = requestAnimationFrame(loop);
  requestAnimationFrame(() => root.classList.add('in'));

  return {
    setProgress(p) { if (bar) bar.style.transform = `scaleX(${Math.max(0.04, Math.min(1, p))})`; },
    fail(msg) { stopped = true; cancelAnimationFrame(raf); root.classList.add('error'); const p = root.querySelector('.intro-sub'); if (p) p.textContent = msg; },
    async done() {
      this.setProgress(1);
      const minMs = reduce ? 0 : 1500;
      const wait = minMs - (performance.now() - t0);
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      if (reduce) { root.hidden = true; return; }
      // accelerazione finale, poi l'overlay si apre sulla mappa
      const b0 = performance.now();
      const ramp = () => { boost = Math.min(1, (performance.now() - b0) / 650); if (boost < 1 && !stopped) requestAnimationFrame(ramp); };
      ramp();
      root.classList.add('out');
      await new Promise(r => setTimeout(r, 900));
      stopped = true; cancelAnimationFrame(raf);
      root.removeEventListener('pointermove', onPointer);
      root.hidden = true;
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
