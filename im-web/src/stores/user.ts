import { defineStore } from 'pinia';
import { ref } from 'vue';
import { getSelf } from '@/api/user';
import type { UserVO } from '@/api/user/types';

export const useUserStore = defineStore('user', () => {
  const userInfo = ref<UserVO>({ id: 0, nickName: '' });

  const setUserInfo = (info: UserVO) => {
    userInfo.value = info;
  };

  const clear = () => {
    userInfo.value = { id: 0, nickName: '' };
  };

  const loadUser = async () => {
    const info = await getSelf();
    setUserInfo(info);
    if (info.isBanned) {
      throw new Error('账户已被封禁');
    }
  };

  return {
    userInfo,
    setUserInfo,
    clear,
    loadUser
  };
});
