import { defineStore } from 'pinia';
import { ref } from 'vue';
import { getThemeAccent, setThemeAccent as persistThemeAccent } from '@/utils/theme';

export const useConfigStore = defineStore('config', () => {
  const fullScreen = ref(true);
  const themeAccent = ref(getThemeAccent());
  const setFullScreen = (value: boolean) => {
    fullScreen.value = value;
  };

  const setThemeAccent = (color: string) => {
    themeAccent.value = persistThemeAccent(color);
    return themeAccent.value;
  };

  return {
    fullScreen,
    themeAccent,
    setFullScreen,
    setThemeAccent
  };
});
