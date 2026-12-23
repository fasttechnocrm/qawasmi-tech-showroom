/* CELINE · realistic video performance.
   Celine is filmed footage (generated clips on a green screen). This module plays the clip that fits what
   she is doing (waiting, talking, greeting, presenting the page, listening, saying goodbye), removes the
   green in WebGL and hands the engine a transparent frame to draw.

   Moving from one clip to the next is done the way a film editor and an animator would do it together:
   1. Cut on matching poses. The motion map (data/celine/video-motion.js) describes her pose 12 times per
      second in every clip. Before leaving a clip the player looks a moment ahead and picks the instant
      where her body is closest to a pose in the next clip, and enters the next clip at that pose - not
      blindly at its first frame.
   2. Move, don't dissolve. While the two clips overlap, each one is bent towards the other: head, torso and
      hips slide, each leg is carried by its own edges and the feet travel with it. The pictures lie on top
      of each other, so there is no double image - she appears to shift her weight or take a small step.
   3. Human timing. The move eases in and out, and takes longer the further she has to move.
   4. Waiting never jumps. A clip that repeats continues from a matching moment of its calm part through
      a second player, instead of snapping back to its first frame.
   window.CELINE_VIDEO_CLIPS (data/celine/video-clips.js): {name:{src:url}}.
   window.CELINE_VIDEO_MOTION (data/celine/video-motion.js): built by tools/celine-motion-analyze.py.
   Without the motion map the player still works: it changes clips with a plain dissolve. */
(function () {
  "use strict";
  var CLIPS = window.CELINE_VIDEO_CLIPS || {};
  var reduced = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced || !CLIPS.idle || !CLIPS.idle.src) {
    window.CELINE_VIDEO = null;
    return;
  }
  var W = 540,
    H = 960,
    cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  var gl = null;
  try {
    gl = cv.getContext("webgl", {
      premultipliedAlpha: true,
      alpha: true,
      antialias: false,
      preserveDrawingBuffer: true,
    });
  } catch (e) {}
  if (!gl) {
    window.CELINE_VIDEO = null;
    return;
  }
  var VS = "attribute vec2 p;varying vec2 v;void main(){v=p*.5+.5;gl_Position=vec4(p,0.,1.);}";
  /* key: how much greener a pixel is than its red/blue; soft edge, green spill pulled out of hair and suit.
     warp: during a move each clip is bent towards the other one - head, torso and hips slide along a straight
     line, every leg is carried by its own two edges and the feet travel with their leg - so the two pictures
     lie on top of each other while one takes over from the other. */
  var FS =
    "precision mediump float;varying vec2 v;uniform sampler2D a;uniform sampler2D b;uniform float w;uniform vec2 px;" +
    "uniform vec4 T0;uniform vec4 T1;uniform vec4 A0;uniform vec4 A1;uniform vec4 B0;uniform vec4 B1;uniform vec4 dA;uniform vec4 dB;" +
    "uniform vec4 yy;uniform vec2 fA;uniform vec2 fB;uniform float y0;" +
    "vec4 key(sampler2D s,vec2 u){vec3 c=texture2D(s,u).rgb;float m=max(c.r,c.b),d=c.g-m;float al=1.-smoothstep(.06,.2,d);" +
    "if(u.x<0.||u.x>1.||u.y<0.||u.y>1.)al=0.;c.g=min(c.g,m+.02);return vec4(c*al,al);}" +
    "vec4 ln(vec4 L0,vec4 L1,float y){vec4 L=L0+L1*(y-y0);float m=(L.y+L.z)*.5;if(L.y>L.z){L.y=m;L.z=m;}return L;}" +
    "vec3 warp(vec4 S0,vec4 S1,vec4 d,vec2 f){float x=v.x,yi=1.-v.y,ys=yi,k=1.;" +
    "if(f.y>.5){ys=yi-mix(d.w,d.y,clamp((yy.w-yi)/(yy.w-yy.x),0.,1.15));" +
    "float xu=x-mix(d.z,d.x,clamp((yy.y-yi)/(yy.y-yy.x),0.,1.15));" +
    "vec4 T=ln(T0,T1,min(yi,yy.z)),S=ln(S0,S1,min(ys,yy.z));float xs;float kk=1.;" +
    "if(yi>yy.z){xs=x<(T.y+T.z)*.5?x-(T.x+T.y-S.x-S.y)*.5:x-(T.z+T.w-S.z-S.w)*.5;}" +
    "else if(x<T.x)xs=x-T.x+S.x;" +
    "else if(x<T.y)xs=S.x+(x-T.x)*(S.y-S.x)/max(T.y-T.x,.0005);" +
    "else if(x<T.z){xs=S.y+(x-T.y)*(S.z-S.y)/max(T.z-T.y,.0005);kk=smoothstep(0.,.004,S.z-S.y);}" +
    "else if(x<T.w)xs=S.z+(x-T.z)*(S.w-S.z)/max(T.w-T.z,.0005);" +
    "else xs=x-T.w+S.w;" +
    "float kl=smoothstep(yy.y-.025,yy.y+.03,yi);x=mix(xu,xs,kl);k=mix(1.,kk,kl);}" +
    "return vec3(f.x>.5?1.-x:x,1.-ys,k);}" +
    "vec4 soft(sampler2D s,vec3 q){vec2 u=q.xy;vec4 c=key(s,u);float n=min(min(key(s,u+vec2(px.x,0.)).a,key(s,u-vec2(px.x,0.)).a),min(key(s,u+vec2(0.,px.y)).a,key(s,u-vec2(0.,px.y)).a));" +
    "float k=min(c.a,mix(n,c.a,.35));return (c.a>0.?c*(k/c.a):c)*q.z;}" +
    "void main(){vec4 A=soft(a,warp(A0,A1,dA,fA));if(w<=0.){gl_FragColor=A;return;}vec4 B=soft(b,warp(B0,B1,dB,fB));gl_FragColor=mix(A,B,w);}";
  function sh(t, s) {
    var o = gl.createShader(t);
    gl.shaderSource(o, s);
    gl.compileShader(o);
    if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o));
    return o;
  }
  var prog, uW, U = {}, texA, texB;
  try {
    prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
    gl.useProgram(prog);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(gl.getUniformLocation(prog, "a"), 0);
    gl.uniform1i(gl.getUniformLocation(prog, "b"), 1);
    gl.uniform2f(gl.getUniformLocation(prog, "px"), 1 / W, 1 / H);
    uW = gl.getUniformLocation(prog, "w");
    ["T0", "T1", "A0", "A1", "B0", "B1", "dA", "dB", "yy", "fA", "fB", "y0"].forEach(function (n) {
      U[n] = gl.getUniformLocation(prog, n);
    });
    texA = mkTex();
    texB = mkTex();
    gl.viewport(0, 0, W, H);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  } catch (e) {
    window.CELINE_VIDEO = null;
    return;
  }
  function mkTex() {
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  var lost = false;
  cv.addEventListener(
    "webglcontextlost",
    function (e) {
      e.preventDefault();
      lost = true;
    },
    false,
  );

  /* ---- motion map ---- */
  var M = window.CELINE_VIDEO_MOTION || null,
    FPS = (M && M.fps) || 12,
    NPC = (M && M.npc) || 0,
    NA = 11; /* numbers per sample in "a": head x, head top, feet bottom, 4 leg edges (a, b each) */
  var Y0 = M ? M.y0 : 0.75,
    YHIP = M ? M.yhip : 0.585,
    YANK = M ? M.yank : 0.875;
  function motion(k) {
    var c = M && M.clips && M.clips[k];
    if (!c || !c.a || !c.p) return null;
    if (!c.A) {
      var i,
        n = Math.floor(c.a.length / NA);
      c.n = n;
      c.A = new Float32Array(n * NA);
      for (i = 0; i < n * NA; i++) c.A[i] = c.a[i] / 10000;
      c.P = new Float32Array(n * NPC);
      for (i = 0; i < n * NPC; i++) c.P[i] = c.p[i] / 20;
    }
    return c;
  }
  /* her measured pose at a moment of a clip, in screen space (mirrored when the clip is mirrored) */
  function geom(m, time, flip, out) {
    var f = Math.max(0, Math.min(m.n - 1, time * FPS)),
      i = Math.min(m.n - 2, Math.floor(f)),
      k = f - i,
      A = m.A,
      a = i * NA,
      b = a + NA,
      j;
    if (i < 0) {
      i = 0;
      a = 0;
      b = 0;
    }
    for (j = 0; j < NA; j++) out[j] = A[a + j] + (A[b + j] - A[a + j]) * k;
    if (flip) {
      var l0 = out[3],
        l1 = out[4],
        g0 = out[5],
        g1 = out[6];
      out[0] = 1 - out[0];
      out[3] = 1 - out[9];
      out[4] = -out[10];
      out[9] = 1 - l0;
      out[10] = -l1;
      out[5] = 1 - out[7];
      out[6] = -out[8];
      out[7] = 1 - g0;
      out[8] = -g1;
    }
    return out;
  }
  function hipX(g) {
    var k = YHIP - Y0;
    return (g[3] + g[4] * k + g[9] + g[10] * k) / 2;
  }
  /* how far apart two poses are. pose: upper body, in units of "one sample of natural motion";
     leg: how far the leg edges have to travel at the ankles; shift: how far head and hips have to slide */
  var CA = new Float32Array(NA),
    CB = new Float32Array(NA),
    COST = { pose: 0, leg: 0, shift: 0, all: 0 };
  function cost(ma, i, mb, j) {
    var s = 0,
      n = 0,
      d,
      k,
      q,
      ia,
      ib;
    for (k = -1; k <= 1; k++) {
      ia = i + k;
      ib = j + k;
      if (ia < 0 || ib < 0 || ia >= ma.n || ib >= mb.n) continue;
      d = 0;
      for (q = 0; q < NPC; q++) {
        var x = ma.P[ia * NPC + q] - mb.P[ib * NPC + q];
        d += x * x;
      }
      s += Math.sqrt(d);
      n++;
    }
    geom(ma, i / FPS, false, CA);
    geom(mb, j / FPS, false, CB);
    var ka = YANK - Y0,
      leg = 0;
    for (q = 3; q < 11; q += 2) leg += Math.abs(CA[q] + CA[q + 1] * ka - CB[q] - CB[q + 1] * ka);
    var shift = Math.abs(CA[0] - CB[0]) + Math.abs(hipX(CA) - hipX(CB)) + Math.abs(CA[1] - CB[1]) * 2;
    COST.pose = n ? s / n : 0;
    COST.leg = leg;
    COST.shift = shift;
    COST.all = COST.pose + leg * 26 + shift * 40;
    return COST.all;
  }

  /* ---- clips ---- */
  var V = {};
  /* a clip may have an Arabic-spoken take ("<name>_ar"); it is used while the page is in Arabic */
  function isAr() {
    return (document.documentElement.getAttribute("lang") || "ar").slice(0, 2) === "ar";
  }
  /* one player of a clip. A clip gets a second player only when it has to continue into itself. */
  function mkEl(c) {
    var v = document.createElement("video");
    v.muted = true;
    v.defaultMuted = true;
    v.playsInline = true;
    v.setAttribute("playsinline", "");
    v.setAttribute("muted", "");
    v.preload = "auto";
    v.crossOrigin = "anonymous";
    v.loop = false;
    v.src = c.src;
    var e = { c: c, n: c.n, v: v, ok: false, bad: false, up: false, flip: false };
    v.addEventListener("loadeddata", function () {
      e.ok = true;
    });
    v.addEventListener("error", function () {
      e.bad = true;
    });
    try {
      v.load();
    } catch (x) {}
    c.e.push(e);
    return e;
  }
  function clip(n) {
    var k = isAr() && CLIPS[n + "_ar"] && CLIPS[n + "_ar"].src ? n + "_ar" : n;
    if (V[k]) return V[k];
    var s = CLIPS[k];
    if (!s || !s.src) return null;
    var c = { n: n, k: k, src: s.src, m: motion(k), e: [] };
    V[k] = c;
    mkEl(c);
    return c;
  }
  function has(n) {
    var c = clip(n);
    return !!c && !c.e[0].bad;
  }
  function usable(n) {
    var c = clip(n);
    return !!c && c.e[0].ok && !c.e[0].bad;
  }
  /* a loaded player of the clip that is not on screen right now */
  function freeEl(c) {
    for (var i = 0; i < c.e.length; i++) {
      var e = c.e[i];
      if (e !== cur && e !== prev && e.ok && !e.bad) return e;
    }
    if (c.e.length < 2) mkEl(c);
    return null;
  }
  /* speaking family: an opening gesture once per sentence, then talking takes that alternate */
  var talkI = 0,
    introFor = null;
  function talkClip() {
    var t = ["talkA", "talkB"].filter(usable);
    if (!t.length) return usable("idle") ? "idle" : null;
    talkI++;
    return t[talkI % t.length];
  }
  function pick(want, gid) {
    if (want === "bye") return usable("bye") ? "bye" : talkClip();
    if (want === "greet" || want === "present") {
      if (introFor !== gid && usable(want)) {
        introFor = gid;
        return want;
      }
      return talkClip();
    }
    if (want === "talk") return talkClip();
    if (want === "listen") return usable("listen") ? "listen" : "idle";
    return "idle";
  }
  function group(n) {
    return n === "idle" ? "idle" : n === "listen" ? "listen" : n === "bye" ? "bye" : "talk";
  }
  function isGesture(n) {
    return n === "greet" || n === "present" || n === "bye";
  }

  var mirror = false,
    cur = null /* player on screen */,
    prev = null /* player she is moving away from */,
    plan = null /* the next move: {e, n, sa, sb, D, loop} */,
    fadeT = 0,
    fadeD = 0.4,
    LEAD = 0.14 /* seconds a player needs to get a frame ready after a jump */,
    lastTick = 0,
    drawn = false,
    wantSince = 0,
    lastWant = "idle",
    byeDone = false;
  function nowS() {
    return performance.now() / 1000;
  }
  function dur(e) {
    var d = e.v.duration;
    return d > 0 && isFinite(d) ? d : (e.c.m && e.c.m.d) || 0;
  }
  function play(e) {
    try {
      var p = e.v.play();
      if (p && p.catch) p.catch(function () {});
    } catch (x) {}
  }
  function pause(e) {
    try {
      e.v.pause();
    } catch (x) {}
  }
  function seek(e, s) {
    pause(e);
    try {
      if (Math.abs(e.v.currentTime - s) > 0.012) e.v.currentTime = s;
    } catch (x) {}
    e.up = false;
  }
  function upload(tex, unit, o) {
    var v = o.v;
    if (v.readyState < 2 || v.seeking) return o.up;
    try {
      gl.activeTexture(unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v);
      o.up = true;
    } catch (e) {
      o.bad = true;
      return false;
    }
    return true;
  }
  function ended(o) {
    var v = o.v,
      d = dur(o);
    return v.ended || (d > 0 && v.currentTime >= d - 0.045);
  }

  /* Decide how to get from the clip on screen into clip n.
     o.wait: how long she may keep doing what she does while a good moment comes up;
     o.beta: how much every waited second costs (0 = no hurry); o.loop: the clip is simply running out. */
  function makePlan(n, o) {
    var c = clip(n);
    if (!c) return false;
    var e = freeEl(c);
    if (!e) return false;
    var A = cur,
      ma = A.c.m,
      mb = c.m,
      tc = A.v.currentTime,
      da = dur(A),
      db = dur(e),
      frozen = A.v.paused || ended(A),
      self = c === A.c,
      gest = isGesture(n);
    var ta = frozen ? tc : Math.min(Math.max(tc + LEAD, o.loop ? da - 0.4 : 0), Math.max(tc, da - 0.06)),
      tb = 0,
      D = 0.42,
      found = false;
    if (ma && mb && da > 0 && db > 0) {
      var i0 = Math.ceil((tc + LEAD) * FPS),
        i1 = Math.floor(Math.min(tc + o.wait, da - 0.3) * FPS);
      if (frozen || i1 < i0) i0 = i1 = Math.max(0, Math.min(ma.n - 1, Math.round(ta * FPS)));
      var j0 = gest ? 2 : 0,
        j1 = gest ? 3 : Math.floor(Math.max(0, db - 2.2) * FPS),
        best = 1e9,
        bi = -1,
        bj = -1,
        i,
        j;
      for (i = i0; i <= i1; i++) {
        /* a clip that continues into itself goes back a good while, and the further back the better,
           so the repeat is long and never looks like a tic */
        var jm = self ? Math.min(j1, i - Math.round(2.4 * FPS)) : j1;
        for (j = j0; j <= jm; j++) {
          var cst = cost(ma, i, mb, j) + (frozen ? 0 : o.beta * (i / FPS - tc)) + Math.random() * 0.5;
          if (self) cst -= ((i - j) / FPS) * 1.2;
          if (o.loop) cst -= (i / FPS - tc) * 2; /* nothing is waiting: use the clip up to its end */
          if (cst < best) {
            best = cst;
            bi = i;
            bj = j;
          }
        }
      }
      if (bi >= 0) {
        cost(ma, bi, mb, bj);
        /* a small adjustment is quick; a step to another stance takes the time a real step takes */
        D = Math.max(0.34, Math.min(0.78, 0.3 + COST.pose * 0.014 + COST.leg * 1.05 + COST.shift * 1.6));
        if (!frozen) ta = bi / FPS;
        tb = bj / FPS;
        found = true;
      }
    }
    /* the poses meet in the middle of the move, so both clips start half a move earlier */
    var off = found ? Math.max(0, Math.min(D / 2, tb, frozen ? 0 : ta - tc - 0.05)) : 0;
    if (frozen && found) off = Math.min(D / 2, tb);
    plan = { e: e, n: n, sa: frozen ? tc : ta - off, sb: Math.max(0, tb - off), D: D, loop: !!o.loop };
    seek(e, plan.sb);
    return true;
  }
  function dropPlan() {
    if (plan) pause(plan.e);
    plan = null;
  }
  function startMove(t) {
    prev = cur;
    cur = plan.e;
    cur.flip = plan.n === "present" && mirror;
    cur.up = false;
    fadeT = t;
    fadeD = plan.D;
    plan = null;
    play(cur);
  }

  /* ---- drawing ---- */
  var GH = new Float32Array(NA);
  var HP = [0.5, 0.08],
    hpOk = false;
  var GA = new Float32Array(NA),
    GB = new Float32Array(NA),
    GT = new Float32Array(NA);
  function ease(x) {
    x = Math.max(0, Math.min(1, x));
    return x * x * x * (x * (x * 6 - 15) + 10);
  }
  function lines(u0, u1, g) {
    gl.uniform4f(u0, g[3], g[5], g[7], g[9]);
    gl.uniform4f(u1, g[4], g[6], g[8], g[10]);
  }
  function draw(t, okA) {
    var a = okA ? cur : prev || cur,
      b = okA ? prev : null,
      w = 0;
    gl.uniform2f(U.fA, a.flip ? 1 : 0, 0);
    gl.uniform2f(U.fB, 0, 0);
    if (b) {
      var u = ease((t - fadeT) / fadeD),
        ma = a.c.m,
        mb = b.c.m;
      /* the picture changes hands in the middle of the move, while both lie on top of each other */
      var op = Math.max(0, Math.min(1, (u - 0.3) / 0.4));
      op = op * op * (3 - 2 * op);
      w = 1 - op;
      if (ma && mb) {
        geom(ma, a.v.currentTime, a.flip, GA);
        geom(mb, b.v.currentTime, b.flip, GB);
        var hx = GA[0] - GB[0],
          hy = GA[1] - GB[1],
          px = hipX(GA) - hipX(GB),
          fy = GA[2] - GB[2],
          k = 1 - u;
        for (var i = 3; i < NA; i++) GT[i] = GB[i] + (GA[i] - GB[i]) * u;
        lines(U.T0, U.T1, GT);
        lines(U.A0, U.A1, GA);
        lines(U.B0, U.B1, GB);
        /* a (new) starts where b (old) is and settles into its own place; b travels towards a */
        gl.uniform4f(U.dA, -hx * k, -hy * k, -px * k, -fy * k);
        gl.uniform4f(U.dB, hx * u, hy * u, px * u, fy * u);
        gl.uniform4f(U.yy, (GA[1] + GB[1]) / 2 + 0.03, YHIP, YANK, (GA[2] + GB[2]) / 2);
        gl.uniform1f(U.y0, Y0);
        gl.uniform2f(U.fA, a.flip ? 1 : 0, 1);
        gl.uniform2f(U.fB, b.flip ? 1 : 0, 1);
      } else gl.uniform2f(U.fB, b.flip ? 1 : 0, 0);
    }
    /* remember where her head is in the picture just drawn: during a move both clips are shifted
       towards each other, so the head lies between the two measured places */
    var mh = a.c.m;
    if (mh) {
      geom(mh, a.v.currentTime, a.flip, GH);
      HP[0] = GH[0];
      HP[1] = GH[1];
      if (b && b.c.m) {
        var uh = ease((t - fadeT) / fadeD);
        geom(b.c.m, b.v.currentTime, b.flip, GH);
        HP[0] = GH[0] + (HP[0] - GH[0]) * uh;
        HP[1] = GH[1] + (HP[1] - GH[1]) * uh;
      }
      hpOk = true;
    } else hpOk = false;
    gl.uniform1f(uW, b ? w : 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    drawn = true;
  }

  /* want: idle | talk | greet | present | listen | bye ; gid: changes when a new sentence starts;
   mir: mirror the presenting gesture (she points to the page, which is on her other side in English) */
  function tick(want, gid, mir) {
    if (lost) return false;
    var t = nowS();
    lastTick = t;
    mirror = !!mir;
    if (!cur) {
      clip("idle");
      if (!usable("idle")) return false;
      cur = V[isAr() && V.idle_ar ? "idle_ar" : "idle"].e[0];
      seek(cur, 0);
      play(cur); /* warm the clips she needs first, then the rest one by one so the page keeps its bandwidth */
      ["greet", "talkA", "talkB"].forEach(function (n) {
        clip(n);
      });
      ["present", "listen", "bye"].forEach(function (n, i) {
        setTimeout(
          function () {
            clip(n);
          },
          2500 * (i + 1),
        );
      });
    }
    if (want !== lastWant) {
      lastWant = want;
      wantSince = t;
      if (want !== "bye") byeDone = false;
    }
    /* a finished move */
    if (prev && t - fadeT >= fadeD) {
      pause(prev);
      prev = null;
    }
    if (cur.n === "bye" && want === "bye" && ended(cur)) {
      byeDone = true;
      pause(cur); /* hold the last frame until she leaves */
    } else if (cur.v.paused && !ended(cur) && !(cur.n === "bye" && byeDone)) play(cur);

    /* ---- what should happen next ---- */
    if (!prev) {
      var cg = group(cur.n),
        wg = group(want === "greet" || want === "present" || want === "talk" ? "talk" : want),
        need = 0;
      /* talking -> waiting needs the request to hold for a moment (short pauses between sentences) */
      var hold = cg === "talk" && wg === "idle" ? 0.35 : 0;
      if (wg !== cg) {
        if (t - wantSince >= hold) need = 1;
      } else if ((want === "greet" || want === "present") && introFor !== gid && cur.n !== want && usable(want))
        need = 2;
      if (plan && group(plan.n) !== wg && (need || !plan.loop)) dropPlan();
      if (plan && need === 2 && plan.n !== want) dropPlan();
      if (!plan) {
        var sI = talkI,
          sF = introFor,
          n = null,
          ok = true;
        if (need === 1) {
          n = pick(want, gid);
          if (!n || n === cur.n) {
            /* nothing better to show: stay with this clip */
            need = 0;
            talkI = sI;
            introFor = sF;
          }
        }
        if (need === 1) {
          var toTalk = wg === "talk" || wg === "bye";
          ok = makePlan(
            n,
            toTalk ? { wait: 0.45, beta: 6 } : isGesture(cur.n) ? { wait: 1.3, beta: 2 } : { wait: 0.65, beta: 3 },
          );
        } else if (need === 2) {
          introFor = gid;
          ok = makePlan(want, { wait: 0.45, beta: 6 });
        } else if (!(cur.n === "bye" && want === "bye")) {
          var left = dur(cur) - cur.v.currentTime;
          if (left < (isGesture(cur.n) ? 1.05 : 1.6) || ended(cur)) {
            n = pick(want, gid) || "idle";
            ok = makePlan(n, { wait: left, beta: 0, loop: true });
            if (!ok && ended(cur) && n === cur.n) {
              /* no second player yet: start over (first seconds of the page only) */
              seek(cur, 0);
              play(cur);
            }
          }
        }
        if (!ok) {
          talkI = sI;
          introFor = sF;
        }
      }
      if (plan) {
        var pv = plan.e.v;
        if (pv.readyState >= 2 && !pv.seeking && (cur.v.currentTime >= plan.sa - 0.012 || cur.v.paused || ended(cur)))
          startMove(t);
      }
    }
    /* draw */
    var okA = upload(texA, gl.TEXTURE0, cur);
    if (prev) {
      if (!okA) {
        /* new clip not decoded yet: keep showing the old one */ upload(texA, gl.TEXTURE0, prev);
        fadeT = t;
      } else upload(texB, gl.TEXTURE1, prev);
    }
    if (!okA && !prev && !drawn) return false;
    draw(t, okA);
    return true;
  }
  /* the engine stops calling tick() while she is hidden or off screen: stop decoding then */
  setInterval(function () {
    if (cur && nowS() - lastTick > 0.6) {
      pause(cur);
      if (prev) {
        pause(prev);
        prev = null;
      }
    }
  }, 400);
  window.CELINE_VIDEO = {
    canvas: cv,
    tick: tick,
    has: has,
    state: function () {
      return cur ? cur.n : null;
    },
    /* seconds until the named clip reaches its end (also while she is still on her way into it) */
    left: function (n) {
      if (plan && plan.n === n)
        return Math.max(0, dur(plan.e) - plan.sb) + Math.max(0, plan.sa - cur.v.currentTime);
      return cur && cur.n === n && dur(cur) > 0 ? Math.max(0, dur(cur) - cur.v.currentTime) : 0;
    },
    /* what the player is doing right now (for testing) */
    info: function () {
      return {
        clip: cur ? cur.c.k : null,
        time: cur ? cur.v.currentTime : 0,
        from: prev ? prev.c.k : null,
        move: prev ? Math.min(1, (nowS() - fadeT) / fadeD) : 1,
        length: fadeD,
        next: plan ? plan.e.c.k : null,
        map: !!M,
      };
    },
    /* where her head is right now, as fractions of the video frame: [centre x, top of head].
       null when the clip has no motion map, so the caller keeps its fixed crop. */
    head: function () {
      return hpOk ? HP : null;
    },
    /* where the video frame sits relative to the 476x900 figure box of the engine */
    box: { x: -36.6, y: -45.8, w: 549.2, h: 976.4 },
  };
})();
