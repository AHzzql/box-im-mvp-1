//设置环境(打包前修改此变量)
const ENV = "DEV";
const UNI_APP = {}
// 表情包路径
UNI_APP.EMO_URL = "/static/emoji/";

if(ENV=="DEV"){
	UNI_APP.BASE_URL = "http://127.0.0.1:18084/api";
	UNI_APP.WS_URL = "ws://127.0.0.1:18084/im";
	// H5 走本地代理解决跨域问题
	// #ifdef H5
	UNI_APP.BASE_URL = "/api";
	UNI_APP.WS_URL = import.meta.env.VITE_APP_WS_URL || UNI_APP.WS_URL;
	UNI_APP.EMO_URL = "/h5/static/emoji/";
	// #endif
}
if(ENV=="PROD"){
	UNI_APP.BASE_URL = "http://127.0.0.1:18084/api";
	UNI_APP.WS_URL = "ws://127.0.0.1:18084/im";
}
export default UNI_APP