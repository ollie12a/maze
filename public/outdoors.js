// The photographic sky shared by the surface and sky levels (Poly Haven, CC0).
import * as THREE from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";

// Where the sun sits in the photograph, so that shadows fall the right way.
export const SUN = new THREE.Vector3(0.555, 0.742, 0.377).normalize();

let loading = null;
// Puts the sky behind the scene and lets it light things. If it can't load, the old colours stay.
export function applySky(scene, done) {
  loading = loading || new HDRLoader().loadAsync("/kloofendal_48d_partly_cloudy_puresky_2k.hdr").then(t => {
    t.mapping = THREE.EquirectangularReflectionMapping;
    return t;
  });
  loading.then(t => {
    scene.background = scene.environment = t;
    scene.environmentIntensity = 0.6;
    if (done) done();
  }).catch(err => console.warn("Couldn't load the sky picture.", err));
}
