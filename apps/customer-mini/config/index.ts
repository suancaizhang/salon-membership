import { defineConfig } from '@tarojs/cli';
import { config } from 'dotenv';
import { resolve } from 'node:path';
config({path:resolve(__dirname, '../../../.env'), quiet:true});
export default defineConfig({
  projectName: 'customer-mini', date: '2026-11-12', designWidth: 750,
  deviceRatio: {640: 2.34 / 2, 750: 1, 828: 1.81 / 2},
  sourceRoot: 'src', outputRoot: 'dist', framework: 'react',
  compiler: 'webpack5', plugins: ['@tarojs/plugin-framework-react', '@tarojs/plugin-platform-weapp'],
  cache: { enable: false },
  defineConstants: { API_BASE_URL: JSON.stringify(process.env.TARO_APP_API_BASE_URL || 'http://127.0.0.1:3100/api'), DEV_LOGIN: process.env.TARO_APP_DEV_LOGIN === 'true' ? 'true' : 'false' },
  mini: { postcss: { pxtransform: { enable:true }, cssModules:{enable:false} } },
});
