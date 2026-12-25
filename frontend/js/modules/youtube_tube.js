/**
 * Aurion - El tubo de YouTube
 *
 * Un tubo lacado en 3D recorre toda la sección. Su tramo central es el que trabaja (buscar,
 * recortar, llenarse) y coincide al píxel con la página en z = 0; las dos colas dan vueltas por
 * el fondo. Se dibuja en dos lienzos: uno detrás de la página y otro delante, solo con el tramo
 * central. El recorrido viaja a la tarjeta gráfica en una textura: 1200 puntos por fotograma.
 */
window.YouTubeTube = (function () {
  const POINTS = 1200;
  const SIDES = 14;
  const FIRST = Math.round(.24 * (POINTS - 1));
  const LAST = Math.round(.76 * (POINTS - 1));
  const CAMERA = 1500;

  const position = new Float32Array(POINTS * 3);
  const velocity = new Float32Array(POINTS * 3);
  const goal = new Float32Array(POINTS * 3);
  const shaped = new Float32Array(POINTS * 3);
  const radius = new Float32Array(POINTS);
  const tint = new Float32Array(POINTS);
  const texels = new Float32Array(POINTS * 12);
  let aimedAt = 0;

  const VERTEX = `#version 300 es
  precision highp float;
  uniform sampler2D path; uniform vec2 size; uniform vec2 camera;
  in vec2 corner; out vec3 normal; out float tone; out float depth;
  void main() {
    int i = int(corner.x);
    vec4 centre = texelFetch(path, ivec2(i, 0), 0), a = texelFetch(path, ivec2(i, 1), 0), b = texelFetch(path, ivec2(i, 2), 0);
    vec3 side = cos(corner.y) * a.xyz + sin(corner.y) * b.xyz, along = cross(a.xyz, b.xyz);
    normal = normalize(side - along * b.w); tone = a.w;
    vec3 world = centre.xyz + side * centre.w; depth = world.z;
    float scale = ${CAMERA}. / (${CAMERA}. - world.z);
    vec2 screen = (world.xy - size * .5 + camera * world.z) * scale;
    gl_Position = vec4(screen.x / size.x * 2., -screen.y / size.y * 2., -world.z / 2400., 1.);
  }`;

  // tone: 0 cola, 1 línea llena, 2 línea vacía
  const FRAGMENT = `#version 300 es
  precision highp float;
  uniform vec3 tail, line, empty, field;
  in vec3 normal; in float tone; in float depth; out vec4 colour;
  void main() {
    vec3 n = normalize(normal), light = normalize(vec3(-.38, -.78, .62)), half_ = normalize(light + vec3(0, 0, 1));
    vec3 base = tone < 1. ? mix(tail, line, tone) : mix(line, empty, tone - 1.);
    float diffuse = max(dot(n, light), 0.), rim = pow(1. - max(n.z, 0.), 2.6), shine = max(dot(n, half_), 0.);
    vec3 lit = base * (.6 + .5 * diffuse) - base * max(n.y, 0.) * .2 + base * rim * .1;
    lit += vec3(1.) * mix(.42, 1., min(tone, 1.)) * (pow(shine, 70.) * .75 + pow(shine, 9.) * .13);
    colour = vec4(mix(lit, field, clamp(-depth / 760., 0., 1.) * .62), 1.);
  }`;

  function compile(gl, program, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }

  /**
   * Prepara un lienzo para dibujar los puntos `from`..`to`. La tarjeta gráfica compila por su cuenta:
   * hasta que acaba, paint() devuelve false y no para la ventana.
   */
  function make(canvas, from, to) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true });
    if (!gl) throw new Error('WebGL2 no disponible');
    const program = gl.createProgram();
    compile(gl, program, gl.VERTEX_SHADER, VERTEX);
    compile(gl, program, gl.FRAGMENT_SHADER, FRAGMENT);
    gl.linkProgram(program);
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    const triangles = [];
    let at = null;

    function isReady() {
      if (at) return true;
      if (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) return false;
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      prepare();
      return true;
    }

    function prepare() {
      gl.useProgram(program);
      const corners = [];
      for (let i = from; i <= to; i++) for (let j = 0; j < SIDES; j++) corners.push(i, j / SIDES * Math.PI * 2);
      for (let i = 0; i < to - from; i++) {
        for (let j = 0; j < SIDES; j++) {
          const a = i * SIDES + j, b = i * SIDES + (j + 1) % SIDES;
          triangles.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.STATIC_DRAW);
      const corner = gl.getAttribLocation(program, 'corner');
      gl.enableVertexAttribArray(corner);
      gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(triangles), gl.STATIC_DRAW);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, POINTS, 3, 0, gl.RGBA, gl.FLOAT, null);
      gl.enable(gl.DEPTH_TEST);
      at = Object.fromEntries(['size', 'camera', 'tail', 'line', 'empty', 'field'].map(name => [name, gl.getUniformLocation(program, name)]));
    }

    function paint(width, height, density, colours, camera) {
      if (gl.isContextLost()) return true;
      if (!isReady()) return false;
      const w = Math.round(width * density), h = Math.round(height * density);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.viewport(0, 0, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, POINTS, 3, gl.RGBA, gl.FLOAT, texels);
      gl.uniform2f(at.size, width, height);
      gl.uniform2f(at.camera, camera[0], camera[1]);
      for (const name of ['tail', 'line', 'empty', 'field']) gl.uniform3fv(at[name], colours[name]);
      gl.drawElements(gl.TRIANGLES, triangles.length, gl.UNSIGNED_INT, 0);
      return true;
    }

    /** Suelta la memoria de vídeo del lienzo; el siguiente paint() lo devuelve a su tamaño. */
    const shrink = () => { canvas.width = canvas.height = 1; };
    shrink();
    return { paint, shrink };
  }

  /** Curva suave por unos puntos, repartida en `count` muestras a la misma distancia. */
  function curve(points, count) {
    const dense = [];
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[Math.max(0, i - 1)], b = points[i], c = points[i + 1], d = points[Math.min(points.length - 1, i + 2)];
      for (let step = 0; step < 40; step++) {
        const t = step / 40;
        dense.push([0, 1, 2].map(k => .5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t)));
      }
    }
    dense.push(points.at(-1));
    const length = [0];
    for (let i = 1; i < dense.length; i++) {
      length.push(length[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1], dense[i][2] - dense[i - 1][2]));
    }
    const even = [];
    for (let i = 0, j = 0; i < count; i++) {
      const target = length.at(-1) * i / (count - 1);
      while (j < length.length - 2 && length[j + 1] < target) j++;
      const f = (target - length[j]) / ((length[j + 1] - length[j]) || 1);
      even.push(dense[j].map((value, k) => value + (dense[j + 1][k] - value) * f));
    }
    return even;
  }

  /** Nuevo sitio del tubo: el tramo recto y las dos colas. Con `snap` salta sin animar. */
  function aim(x, width, y, left, right, snap) {
    const before = curve([[x, y, 0], ...left], FIRST + 1);
    const after = curve([[x + width, y, 0], ...right], POINTS - LAST);
    for (let i = 0; i < POINTS; i++) {
      goal.set(i < FIRST ? before[FIRST - i] : i > LAST ? after[i - LAST] : [x + width * (i - FIRST) / (LAST - FIRST), y, 0], i * 3);
    }
    aimedAt = performance.now();
    if (snap) { position.set(goal); velocity.fill(0); }
  }

  const tailShare = i => (i < FIRST ? (FIRST - i) / FIRST : i > LAST ? (i - LAST) / (POINTS - LAST) : 0);

  /** Cada punto persigue su sitio con un muelle; las colas salen más tarde y dan el latigazo. */
  function step(dt, now, calm) {
    let alive = false;
    const half = dt / 2;
    for (let i = 0; i < POINTS; i++) {
      const share = tailShare(i);
      if (!calm && now - aimedAt < share * 260) { alive = true; continue; }
      const stiff = 15 - share * 7, pull = stiff * stiff, drag = 2 * (share ? .82 : .9) * stiff;
      for (let j = i * 3; j < i * 3 + 3; j++) {
        if (calm) { position[j] = goal[j]; continue; }
        const gap = goal[j] - position[j];
        if (gap === 0 && velocity[j] === 0) continue;
        for (let round = 0; round < 2; round++) {
          velocity[j] += (pull * (goal[j] - position[j]) - drag * velocity[j]) * half;
          position[j] += velocity[j] * half;
        }
        if (Math.abs(velocity[j]) > .5 || Math.abs(goal[j] - position[j]) > .06) alive = true;
        else { position[j] = goal[j]; velocity[j] = 0; }
      }
    }
    return alive;
  }

  /**
   * Deja listo el recorrido con su grosor y su color. shape(u, f, share, out) los decide:
   * f va de 0 a 1 por el tramo recto (null en las colas) y out es [x, y, z, radio, tono].
   */
  function pack(shape) {
    const out = [0, 0, 0, 0, 0];
    for (let i = 0; i < POINTS; i++) {
      const j = i * 3;
      out[0] = position[j]; out[1] = position[j + 1]; out[2] = position[j + 2];
      shape(i / (POINTS - 1), i >= FIRST && i <= LAST ? (i - FIRST) / (LAST - FIRST) : null, tailShare(i), out);
      shaped[j] = out[0]; shaped[j + 1] = out[1]; shaped[j + 2] = out[2];
      radius[i] = out[3]; tint[i] = out[4];
    }
    let nx = 0, ny = 1, nz = 0;
    for (let i = 0; i < POINTS; i++) {
      const previous = Math.max(0, i - 1), next = Math.min(POINTS - 1, i + 1);
      let tx = shaped[next * 3] - shaped[previous * 3], ty = shaped[next * 3 + 1] - shaped[previous * 3 + 1], tz = shaped[next * 3 + 2] - shaped[previous * 3 + 2];
      const length = Math.hypot(tx, ty, tz) || 1;
      tx /= length; ty /= length; tz /= length;
      const dot = nx * tx + ny * ty + nz * tz;
      nx -= tx * dot; ny -= ty * dot; nz -= tz * dot;
      const size = Math.hypot(nx, ny, nz) || 1;
      nx /= size; ny /= size; nz /= size;
      const p = i * 4, a = (POINTS + i) * 4, b = (2 * POINTS + i) * 4;
      texels[p] = shaped[i * 3]; texels[p + 1] = shaped[i * 3 + 1]; texels[p + 2] = shaped[i * 3 + 2]; texels[p + 3] = radius[i];
      texels[a] = nx; texels[a + 1] = ny; texels[a + 2] = nz; texels[a + 3] = tint[i];
      texels[b] = ty * nz - tz * ny; texels[b + 1] = tz * nx - tx * nz; texels[b + 2] = tx * ny - ty * nx;
      texels[b + 3] = Math.max(-2.5, Math.min(2.5, (radius[next] - radius[previous]) / length));
    }
  }

  return { make, aim, step, pack, POINTS, FIRST, LAST };
})();
