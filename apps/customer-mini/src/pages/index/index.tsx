import { Text, View } from '@tarojs/components';
export default function CustomerHome() {
  return <View className="page"><View className="mark">禾</View><Text className="brand">青禾会员</Text><Text className="title">安心的日常，{'\n'}从熟悉的小店开始。</Text><View className="card"><Text className="card-title">门店正在准备中</Text><Text className="body">顾客端尚未开放。正式启用后，您可以从门店入口查询自己的会员权益和消费记录。</Text></View><Text className="footer">当前为开发验收版本 · 暂不开放付款</Text></View>;
}
