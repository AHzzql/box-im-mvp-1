/** 消息类型（对齐 OSS enums） */
export const MESSAGE_TYPE = {
  TEXT: 0,
  IMAGE: 1,
  FILE: 2,
  AUDIO: 3,
  VIDEO: 4,
  RECALL: 10,
  READED: 11,
  RECEIPT: 12,
  TIP_TIME: 20,
  TIP_TEXT: 21,
  LOADING: 30,
  ACT_RT_VOICE: 40,
  ACT_RT_VIDEO: 41,
  FRIEND_NEW: 80,
  FRIEND_DEL: 81,
  FRIEND_ONLINE: 82,
  FRIEND_DND: 83,
  FRIEND_TOP: 84,
  GROUP_NEW: 90,
  GROUP_DEL: 91,
  GROUP_DND: 92,
  GROUP_TOP: 93
} as const;

/** 终端类型 */
export const TERMINAL_TYPE = {
  WEB: 0,
  APP: 1
} as const;

/** 消息状态 */
export const MESSAGE_STATUS = {
  FAILED: -2,
  SENDING: -1,
  PENDING: 0,
  DELIVERED: 1,
  RECALL: 2,
  READED: 3
} as const;

/** 会话类型 */
export const CONVERSATION_TYPE = {
  PRIVATE: 1,
  GROUP: 2,
  SYSTEM: 3
} as const;

/** 强制下线类型 */
export const FORCE_LOGOUT_TYPE = {
  KICKED: 1,
  BANNED: 2,
  UNREG: 3
} as const;
