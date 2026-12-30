import * as THREE from '../vendor/three.module.js';

/**
 * Rayleigh + Mie Atmospheric Scattering Sky Dome, IBL environment scene builder,
 * and screen-space Crepuscular Rays (god-rays) post-processing shader!
 */

export function buildRayleighSkyDome(th = {}, sunDir = new THREE.Vector3(-0.34, 0.16, -0.92).normalize()) {
  const geo = new THREE.SphereGeometry(1480, 48, 28);
  const isNight = Boolean(th.isNight);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uZenith: { value: new THREE.Color(th.zenith || '#4c7fb8') },
      uMid: { value: new THREE.Color(th.mid || '#c9d0d6') },
      uHorizon: { value: new THREE.Color(th.horizon || '#ffe5b4') },
      uSunColor: { value: new THREE.Color(th.sunColor || '#fff2cc') },
      uIsNight: { value: isNight ? 1.0 : 0.0 },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uZenith;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      uniform vec3 uSunColor;
      uniform float uIsNight;
      varying vec3 vDir;

      float hashStar(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }

      void main() {
        vec3 d = normalize(vDir);
        float mu = dot(d, normalize(uSunDir));
        float elev = max(d.y, 0.0);

        // Optical airmass approximation (longer path near horizon scatters blue out -> warm sunset limb!)
        float opticalDepth = exp(-elev * 5.2);
        // Rayleigh phase function: 3/16pi * (1 + mu^2)
        float rayleighPhase = 0.75 * (1.0 + mu * mu);
        // Henyey-Greenstein Mie forward scattering phase (glowing atmospheric haze halo around sun/moon)
        float g = 0.76;
        float g2 = g * g;
        float miePhase = (1.0 - g2) / pow(max(0.08, 1.0 + g2 - 2.0 * g * mu), 1.5);

        // Base wavelength-dependent sky scattering gradient (NaN-safe pow guards!)
        vec3 rayleighBlue = mix(uMid, uZenith, pow(max(elev, 1e-4), 0.65));
        vec3 scatterExt = mix(rayleighBlue, uHorizon, clamp(opticalDepth * 1.15, 0.0, 1.0));
        // Subtle ozone-tinted limb deepening & horizon glow near sun azimuth
        float sunAzGlow = pow(max(mu, 1e-4), 3.0) * opticalDepth;
        vec3 col = scatterExt * mix(0.86, 1.14, rayleighPhase * 0.55) + uSunColor * sunAzGlow * mix(0.42, 0.16, uIsNight);

        // Crisp Mie forward scattering halo + solar/lunar disc (balanced so skies stay rich & saturated!)
        col += uSunColor * miePhase * mix(0.042, 0.022, uIsNight);
        float disc = smoothstep(0.9972, 0.9992, mu);
        col += mix(vec3(1.18, 1.06, 0.88), vec3(0.92, 1.02, 1.18), uIsNight) * disc;

        // Subtle crisp starfield on night sky tracks
        if (uIsNight > 0.5 && d.y > 0.05) {
          vec2 uvS = floor(d.xz / max(0.18, d.y + 0.18) * 140.0);
          float s = hashStar(uvS);
          float star = smoothstep(0.9945, 0.999, s) * smoothstep(0.05, 0.35, d.y);
          col += vec3(0.75, 0.85, 1.0) * star * 0.9;
        }

        // Subtle warm/cool ground hemisphere below horizon for clean IBL bounce!
        if (d.y < 0.0) {
          float gf = clamp(-d.y * 4.0, 0.0, 1.0);
          col = mix(uHorizon * 0.55, mix(vec3(0.18, 0.16, 0.14), vec3(0.05, 0.06, 0.09), uIsNight), gf);
        }

        gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'rayleigh_sky_dome';
  return mesh;
}

/**
 * Builds a lightweight Image-Based Lighting (IBL) environment scene from our actual
 * Rayleigh sky dome + subtle studio specular rim cards so bikes, helmets, fairings,
 * exhaust pipes & wet tarmac receive crisp physically-coherent sky reflections!
 */
export function buildIBLScene(th = {}, sunDir = new THREE.Vector3(-0.34, 0.16, -0.92).normalize()) {
  const envScene = new THREE.Scene();
  envScene.add(buildRayleighSkyDome(th, sunDir));

  // Crisp directional specular key panel in env map (makes chrome exhausts & helmet visors pop!)
  const sunCard = new THREE.Mesh(
    new THREE.PlaneGeometry(180, 180),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(th.sunColor || '#fff2d0').multiplyScalar(th.isNight ? 1.4 : 2.1),
      side: THREE.DoubleSide,
    })
  );
  sunCard.position.copy(sunDir).multiplyScalar(320);
  sunCard.lookAt(0, 0, 0);
  envScene.add(sunCard);

  return envScene;
}

/**
 * Screen-space radial Crepuscular Rays (god-rays) post-processing ShaderPass.
 * NaN-safe, gated smoothly when the sun is off-screen or behind the camera!
 */
export const CrepuscularRaysShader = {
  uniforms: {
    tDiffuse: { value: null },
    uSunScreen: { value: new THREE.Vector2(0.42, 0.64) },
    uIntensity: { value: 0.14 },
    uRayColor: { value: new THREE.Color('#ffdfa8') },
    uDecay: { value: 0.94 },
    uDensity: { value: 0.56 },
    uWeight: { value: 0.085 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec2 uSunScreen;
    uniform float uIntensity;
    uniform vec3 uRayColor;
    uniform float uDecay;
    uniform float uDensity;
    uniform float uWeight;
    varying vec2 vUv;

    void main() {
      vec4 base = texture2D(tDiffuse, vUv);
      vec3 baseRgb = max(base.rgb, vec3(0.0));
      if (uIntensity <= 0.001) {
        gl_FragColor = vec4(baseRgb, 1.0);
        return;
      }

      // Gate cleanly if sun falls far outside screen margins
      vec2 toSun = vUv - uSunScreen;
      float radialDist = length(toSun);
      vec2 stepUv = (toSun / 16.0) * uDensity;
      vec2 uv = vUv;
      float illum = 1.0;
      float accum = 0.0;

      for (int i = 0; i < 16; i++) {
        uv -= stepUv;
        vec2 cUv = clamp(uv, 0.001, 0.999);
        vec3 s = max(texture2D(tDiffuse, cUv).rgb, vec3(0.0));
        float lum = dot(s, vec3(0.2126, 0.7152, 0.0722));
        // Only scatter bright sun gaps peeking past mountain peaks & towers (zero full-sky whiteout!)
        float mask = smoothstep(0.88, 1.55, lum);
        accum += mask * illum * uWeight;
        illum *= uDecay;
      }

      float falloff = smoothstep(1.15, 0.08, radialDist);
      vec3 rays = uRayColor * accum * falloff * uIntensity;
      gl_FragColor = vec4(baseRgb + rays, 1.0);
    }
  `,
};
