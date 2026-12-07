import { defineConfig } from "vite";

export default defineConfig({
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8000",
    },
  },
  build: {
    rolldownOptions: {
      output: {
        // o three.js (~500 kB) só muda com a versão da biblioteca: num arquivo à parte, ele fica no
        // cache do navegador e cada atualização do app baixa só o código do app (~150 kB)
        codeSplitting: { groups: [{ name: "three", test: /node_modules[\\/]three[\\/]/ }] },
      },
    },
    // o núcleo do three.js sozinho passa dos 500 kB do aviso padrão; não há o que dividir nele
    chunkSizeWarningLimit: 600,
  },
});
