import {defineConfig} from 'vite'

export default defineConfig({
  build: {
    rollupOptions:{
      output:{
        manualChunks(id) {
          if(id.includes('/three/build/three.core.js'))return 'three-core'
          if(id.includes('/node_modules/three/'))return 'three-renderer'
          if(/\/node_modules\/(react|react-dom|scheduler)\//.test(id))return 'react'
        }
      }
    }
  }
})
