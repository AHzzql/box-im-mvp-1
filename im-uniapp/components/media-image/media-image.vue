<template>
	<image class="media-image" :src="local || undefined" />
</template>

<script>
import { readMedia, releaseMedia } from '@/common/media.js'

export default {
	name: 'media-image',
	props: {
		src: String,
		avatar: Boolean,
		pending: Boolean
	},
	data() {
		return { local: '', ready: false, revision: 0, owned: false }
	},
	mounted() {
		if (this.$attrs['lazy-load'] && uni.createIntersectionObserver) {
			this.observer = uni.createIntersectionObserver(this);
			this.observer.relativeToViewport({ top: 300, bottom: 300 }).observe('.media-image', entry => {
				if (entry.intersectionRatio > 0 && !this.ready) {
					this.observer.disconnect();
					this.ready = true;
					this.load();
				}
			});
		} else {
			this.ready = true;
			this.load();
		}
	},
	watch: {
		src: 'load',
		pending: 'load'
	},
	beforeUnmount() {
		this.observer?.disconnect();
		this.release();
	},
	methods: {
		release() {
			this.revision++;
			if (this.owned) releaseMedia(this.local);
			this.local = '';
			this.owned = false;
		},
		async load() {
			this.release();
			if (!this.ready || !this.src) return;
			if (this.pending && !/^https?:/.test(this.src)) {
				this.local = this.src;
				return;
			}
			const revision = this.revision;
			try {
				const path = await readMedia(this.src, this.avatar);
				if (revision !== this.revision) return releaseMedia(path);
				this.local = path;
				this.owned = true;
			} catch {
				this.$emit('error');
			}
		}
	}
}
</script>
