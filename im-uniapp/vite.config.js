import { defineConfig } from "vite"
import uni from "@dcloudio/vite-plugin-uni";
export default defineConfig({
	plugins: [
		uni()
	],
	server: {
		proxy: {
			'/api': {
				logLevel: 'debug',
				target: 'http://127.0.0.1:18084',
				changeOrigin: true
			}
		}
	}
})