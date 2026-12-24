process.env.UNI_INPUT_DIR = __dirname;
process.argv = [process.execPath, 'uni', 'build', '-p', process.argv[2]];
require('@dcloudio/vite-plugin-uni/bin/uni.js');
