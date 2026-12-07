export type Priority = 'High' | 'Medium' | 'Low';

export interface Task {
  id: string;
  name: string;
  owner: string;
  due: string; // YYYY-MM-DD
  priority: Priority;
  done: boolean;
  createdAt: string;
}

export interface Message {
  id: string;
  author: string;
  body: string;
  createdAt: string;
}

export interface VideoLink {
  id: string;
  url: string;
  createdAt: string;
}

export interface HubData {
  tasks: Task[];
  messages: Message[];
  videos: VideoLink[];
}

export interface NewTask {
  name: string;
  owner: string;
  due: string;
  priority: Priority;
}

export type StorageMode = 'cloud' | 'server' | 'local';

export const PRIORITIES: Priority[] = ['High', 'Medium', 'Low'];
