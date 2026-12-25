import type { ObjectDirective } from 'vue';
import { ElMessage } from 'element-plus';
import request from '@/utils/request';

// 只取本地对象路径，沿用请求拦截器和令牌刷新。绝不向正文提供的域名发送凭据。
const mediaPath = /^(?:https?:\/\/[^/]+)?(\/box-im\/(?:image|file)\/\d{8}\/\d+\.[^/?#\\]*)$/;

async function readMedia(url: string, avatar: boolean) {
  const path = mediaPath.exec(url)?.[1];
  if (!path) throw new Error('无效的媒体路径');
  return request<Blob>({
    url: path + (avatar ? '?avatar=true' : ''),
    responseType: 'arraybuffer',
    validateStatus: status => status === 200 || status === 401,
    transformResponse: [(bytes: ArrayBuffer, headers, status) => {
      if (status === 401) return { code: 401 };
      return { code: 200, data: new Blob([bytes], { type: String(headers['content-type'] || 'application/octet-stream') }) };
    }]
  });
}

export async function downloadMedia(url: string, name: string, avatar = false) {
  try {
    const local = /^(blob:|data:image\/)/.test(url);
    const blob = local ? await (await fetch(url)).blob() : await readMedia(url, avatar);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch {
    ElMessage.error('文件不可用或无权下载');
  }
}

type ImageState = { src: string; avatar: boolean; blob?: string; observer?: IntersectionObserver };
const images = new WeakMap<HTMLImageElement, ImageState>();

function release(el: HTMLImageElement) {
  const state = images.get(el);
  state?.observer?.disconnect();
  if (state?.blob) URL.revokeObjectURL(state.blob);
  images.delete(el);
  el.removeAttribute('src');
}

function display(el: HTMLImageElement, src: string, avatar: boolean) {
  const prev = images.get(el);
  if (prev && prev.src === src && prev.avatar === avatar) return;
  release(el);
  if (!src) return;
  const state: ImageState = { src, avatar };
  images.set(el, state);
  if (/^(blob:|data:image\/)/.test(src)) {
    el.src = src;
    return;
  }
  const load = async () => {
    state.observer?.disconnect();
    try {
      const data = await readMedia(src, avatar);
      if (images.get(el) === state) el.src = state.blob = URL.createObjectURL(data);
    } catch {
      if (images.get(el) === state) el.dispatchEvent(new Event('error'));
    }
  };
  if (el.loading === 'lazy' && typeof IntersectionObserver !== 'undefined') {
    state.observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) void load();
    }, { rootMargin: '300px' });
    state.observer.observe(el);
  } else void load();
}

export const vMedia: ObjectDirective<HTMLImageElement, string> = {
  mounted: (el, binding) => display(el, binding.value, binding.arg === 'avatar'),
  updated: (el, binding) => display(el, binding.value, binding.arg === 'avatar'),
  beforeUnmount: release
};
