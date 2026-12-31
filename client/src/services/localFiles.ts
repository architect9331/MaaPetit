/** 程序文件夹里的一份文字：`config/` 下智能体写出来的，或者随程序带的。只有桌面客户端读得到 */
import { invoke } from '@tauri-apps/api/core';

export const readLocalFile = (filename: string) => invoke<string>('read_local_file', { filename });
