/**
 * Mapas reais, carregados sob demanda.
 *
 * A decodificação do WebP acontece fora da thread principal (createImageBitmap), então
 * carregar um mapa 4k não trava a animação. Um corpo só pede o mapa quando aparece grande
 * na tela, e devolve a memória de vídeo quando passa muito tempo pequeno: começa leve
 * e continua leve.
 */
import * as THREE from "three";
import { textureUrl, type TextureManifest } from "../api";

export interface TextureOptions {
  srgb?: boolean;
  mipmaps?: boolean;
  repeatS?: boolean;
}

export class TextureStore {
  private readonly loader: THREE.ImageBitmapLoader;
  private readonly cache = new Map<string, Promise<THREE.Texture>>();
  private readonly loaded = new Map<string, THREE.Texture>();
  private readonly anisotropy: number;
  /** Lado máximo de textura da GPU: decide entre os mapas 8k e 4k. */
  readonly maxSize: number;
  pendingCount = 0;

  constructor(readonly manifest: TextureManifest | null, renderer: THREE.WebGLRenderer, lite = false) {
    this.loader = new THREE.ImageBitmapLoader();
    // premultiplyAlpha "none": a Terra guarda a máscara do oceano no alfa
    this.loader.setOptions({ imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "none" });
    // filtragem anisotrópica é quase de graça numa GPU, mas na CPU (modo leve) é o item mais caro
    // do quadro: 16× custava 25 ms num close da Terra; 2× ainda custava 15 ms
    this.anisotropy = lite ? 1 : Math.min(16, renderer.capabilities.getMaxAnisotropy());
    this.maxSize = renderer.capabilities.maxTextureSize;
  }

  get available(): boolean {
    return this.manifest !== null;
  }

  load(file: string, o: TextureOptions = {}): Promise<THREE.Texture> {
    const key = `${file}|${o.srgb !== false}|${o.mipmaps !== false}`;
    let p = this.cache.get(key);
    if (!p) {
      this.pendingCount++;
      p = this.loader.loadAsync(textureUrl(file, this.manifest?.sizes?.[file])).then((bitmap) => {
        const tex = new THREE.Texture(bitmap as ImageBitmap);
        tex.colorSpace = o.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
        tex.flipY = false; // já veio invertida pelo createImageBitmap
        tex.anisotropy = this.anisotropy;
        tex.wrapS = o.repeatS === false ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        if (o.mipmaps === false) {
          tex.generateMipmaps = false;
          tex.minFilter = THREE.LinearFilter;
        }
        tex.needsUpdate = true;
        this.loaded.set(key, tex);
        return tex;
      }).finally(() => {
        this.pendingCount--;
      });
      p.catch(() => this.cache.delete(key)); // permite tentar de novo
      this.cache.set(key, p);
    }
    return p;
  }

  /** Libera a memória de vídeo; o arquivo continua no cache HTTP do navegador. */
  release(file: string): void {
    for (const [key, tex] of this.loaded) {
      if (!key.startsWith(`${file}|`)) continue;
      const img = tex.image as ImageBitmap | undefined;
      tex.dispose();
      img?.close?.();
      this.loaded.delete(key);
      this.cache.delete(key);
    }
  }
}
