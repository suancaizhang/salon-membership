import React,{useEffect,useState} from 'react';
import {Alert,Typography} from 'antd';
import QRCode from 'qrcode';
export default function WechatEntry({code}:{code:string}) {
 const [image,setImage]=useState('');
 useEffect(()=>{let active=true;QRCode.toDataURL(code,{width:260,margin:2,errorCorrectionLevel:'M'}).then(v=>{if(active)setImage(v);});return()=>{active=false;};},[code]);
 return <div style={{overflowWrap:'anywhere',padding:'16px 0'}}><Alert type="info" title="本次微信服务支付入口" description="请顾客打开顾客小程序，扫描或粘贴本次服务码，核对门店、项目与金额后支付。此入口不代表已经收款。"/>{image&&<img src={image} width={260} height={260} alt="顾客小程序本次服务支付入口" style={{maxWidth:'100%',height:'auto'}}/>}<Typography.Paragraph copyable={{text:code}}>{code}</Typography.Paragraph></div>;
}
