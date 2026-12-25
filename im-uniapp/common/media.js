import UNI_APP from '@/.env.js'
import { buildHeader, refreshAccessToken } from './request.js'

const mediaPath = /^(?:https?:\/\/[^/]+)?(\/box-im\/(?:image|file)\/\d{8}\/\d+\.[^/?#\\]*)$/;

export async function readMedia(src, avatar = false) {
	// 只向本地业务服务发送登录头，不在消息、缓存或下载地址中写入令牌。
	const path = mediaPath.exec(src)?.[1];
	if (!path) throw new Error('无效的媒体路径');
	const url = UNI_APP.BASE_URL + path + (avatar ? '?avatar=true' : '');
	for (let attempt = 0; attempt < 2; attempt++) {
		const res = await new Promise((resolve, reject) => {
			uni.downloadFile({ url, header: buildHeader(), success: resolve, fail: reject });
		});
		if (res.statusCode === 200) return res.tempFilePath;
		releaseMedia(res.tempFilePath);
		if (attempt || res.statusCode !== 401 || !await refreshAccessToken(uni.getStorageSync('loginInfo'))) break;
	}
	throw new Error('媒体不可用');
}

export function releaseMedia(path) {
	// #ifdef H5
	if (path?.startsWith('blob:')) URL.revokeObjectURL(path);
	// #endif
}

const unavailable = () => uni.showToast({ title: '文件不可用或无权访问', icon: 'none' });

export async function previewMedia(src, avatar = false) {
	try {
		const path = await readMedia(src, avatar);
		uni.previewImage({ urls: [path], fail: unavailable });
		// #ifdef H5
		setTimeout(() => releaseMedia(path), 60000);
		// #endif
	} catch {
		unavailable();
	}
}

export async function openMediaFile({ url, name }) {
	try {
		const path = await readMedia(url);
		// #ifdef H5
		const link = document.createElement('a');
		link.href = path;
		link.download = name;
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(() => releaseMedia(path), 1000);
		// #endif
		// #ifndef H5
		uni.openDocument({ filePath: path, fileType: name?.split('.').pop()?.toLowerCase(), showMenu: true, fail: unavailable });
		// #endif
	} catch {
		unavailable();
	}
}
