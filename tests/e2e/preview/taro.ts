import { useEffect } from 'react';
export const useLoad = (fn: (options: Record<string,string>) => void) => useEffect(() => fn(Object.fromEntries(new URLSearchParams(window.location.search))), []);
export const useDidShow = (fn: () => void) => useEffect(fn, []);
export default {
  async request({url,method,data,header}: {url:string;method:string;data?:unknown;header:Record<string,string>}) {
    const response = await fetch(url,{method,headers:header,body:method==='POST'?JSON.stringify(data):undefined});
    return {statusCode:response.status,data:await response.json()};
  },
  getStorageSync(key:string) { const value=sessionStorage.getItem(key); return value?JSON.parse(value):undefined; },
  setStorageSync(key:string,value:unknown) { sessionStorage.setItem(key,JSON.stringify(value)); },
  removeStorageSync(key:string) { sessionStorage.removeItem(key); },
  nextTick(fn:()=>void) { setTimeout(fn,0); },
  async showModal({content}:{content:string}) { return {confirm:window.confirm(content)}; },
  async showToast() {},
  async setClipboardData({data}:{data:string}) { await navigator.clipboard.writeText(data); },
  async scanCode() { throw new Error('Native camera requires device verification'); },
  async login() { throw new Error('Real WeChat login requires device verification'); },
  async requestPayment() {
    // Protocol UI harness only: native return never changes provider state.
    if(sessionStorage.getItem('t16-native-result')==='cancel')throw new Error('requestPayment:fail cancel');
    return {errMsg:'requestPayment:ok'};
  },
  createCanvasContext(id:string) {
    const ctx=(document.getElementById(id) as HTMLCanvasElement).getContext('2d')!;
    return {setFillStyle(color:string){ctx.fillStyle=color;},fillRect:(x:number,y:number,w:number,h:number)=>ctx.fillRect(x,y,w,h),draw(){}};
  },
};
