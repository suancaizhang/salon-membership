import React,{useEffect,useState} from 'react';
import {Alert} from 'antd';
import QRCode from 'qrcode';
export default function AlipayCode({code,expiresAt}:{code:string;expiresAt:string}) {
 const [image,setImage]=useState(''),[expired,setExpired]=useState(Date.now()>=Date.parse(expiresAt));
 useEffect(()=>{let active=true;setImage('');setExpired(Date.now()>=Date.parse(expiresAt));const timer=setTimeout(()=>setExpired(true),Math.max(0,Date.parse(expiresAt)-Date.now()));QRCode.toDataURL(code,{width:260,margin:2,errorCorrectionLevel:'M'}).then(v=>{if(active)setImage(v);}).catch(()=>{if(active)setImage('');});return()=>{active=false;clearTimeout(timer);};},[code,expiresAt]);
 return <div style={{padding:'16px 0'}}><Alert type={expired?'warning':'info'} title={expired?'本单支付宝二维码已过期':'本单支付宝付款二维码'} description={expired?'请查询原支付或请求渠道关闭，核实后再更换结算方式。':'请顾客用支付宝扫一扫，核对门店与金额后付款。以查询渠道结果为准，扫码不自动绑定会员。'}/>{!expired&&image&&<img src={image} width={260} height={260} alt="本单支付宝付款二维码" style={{maxWidth:'100%',height:'auto'}}/>}</div>;
}
