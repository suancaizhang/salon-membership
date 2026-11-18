CREATE FUNCTION salon_exit_export_rows(s uuid,cid uuid,scopes text[],gid uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE out jsonb:='[]'::jsonb;v jsonb;BEGIN
 IF salon_exit_export_authorized(s,cid,scopes,gid) IS NOT TRUE THEN RAISE EXCEPTION 'EXIT_EXPORT_DENIED' USING ERRCODE='P0029';END IF;
 IF 'benefits'=ANY(scopes) THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) INTO v FROM (SELECT l.kind AS kind,l.id,l.id AS source_id,l.member_id,l.remaining_principal_fen::text AS amount,l.remaining_bonus_fen::text AS bonus,l.remaining_unknown_fen::text AS unknown,l.remaining_uses::text AS uses,CASE WHEN l.return_closed_id IS NOT NULL THEN 'returned' WHEN l.return_lock_id IS NOT NULL THEN 'refund_processing' ELSE 'retained' END AS state,l.issued_at::text AS at,jsonb_build_object('originalMemberId',l.original_member_id,'lastTransferId',l.last_transfer_id,'sourceId',COALESCE(l.opening_row_id,l.issuance_receipt_id),'originalContract',salon_transfer_source(s,l.id)->'snapshot')::text AS details FROM benefit_lots l WHERE l.store_id=s ORDER BY l.id LIMIT 10001)r;
  out:=out||v;
 END IF;
 IF 'notices'=ANY(scopes) THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) INTO v FROM (SELECT 'exit_notice'::text AS kind,r.member_id AS id,cid AS source_id,r.member_id,'0'::text AS amount,'0'::text AS bonus,'0'::text AS unknown,NULL::text AS uses,COALESCE(n.result,'pending') AS state,COALESCE(n.occurred_at,r.created_at)::text AS at,COALESCE(n.channel,'not_contacted') AS details FROM exit_recipients r LEFT JOIN LATERAL(SELECT * FROM exit_notices n WHERE n.case_id=cid AND n.member_id=r.member_id ORDER BY n.created_at DESC,n.id DESC LIMIT 1)n ON true WHERE r.case_id=cid ORDER BY r.member_id LIMIT 10001)r;out:=out||v;
 END IF;
 IF 'contacts'=ANY(scopes) THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) INTO v FROM (SELECT 'contact'::text AS kind,member_id AS id,cid AS source_id,member_id,'0'::text AS amount,'0'::text AS bonus,'0'::text AS unknown,NULL::text AS uses,CASE WHEN redacted_at IS NULL THEN 'restricted_exit_use' ELSE 'redacted_copy' END AS state,created_at::text AS at,personal_encrypted AS details FROM exit_recipients WHERE case_id=cid ORDER BY member_id LIMIT 10001)r;out:=out||v;
 END IF;
 IF 'financial'=ANY(scopes) THEN
 SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) INTO v FROM (
   SELECT 'order' AS kind,id,id AS source_id,member_id,total_fen::text AS amount,'0' AS bonus,'0' AS unknown,NULL::text AS uses,status AS state,opened_at::text AS at FROM orders WHERE store_id=s
   UNION ALL SELECT kind,id,COALESCE(issuance_receipt_id,opening_row_id),member_id,remaining_principal_fen::text,remaining_bonus_fen::text,remaining_unknown_fen::text,remaining_uses::text,CASE WHEN return_closed_id IS NOT NULL THEN 'returned' WHEN return_lock_id IS NOT NULL THEN 'return_processing' ELSE 'active' END,issued_at::text FROM benefit_lots WHERE store_id=s
   UNION ALL SELECT '收款/'||method||COALESCE('/'||external_channel,''),id,order_id,NULL,amount_fen::text,'0','0',NULL,'received',received_at::text FROM cash_entries WHERE store_id=s
   UNION ALL SELECT '预付/'||funding_mode,id,reservation_id,member_id,amount_fen::text,bonus_fen::text,'0',NULL,kind,booked_at::text FROM prepay_closures WHERE store_id=s
   UNION ALL SELECT '混合补差/'||method||COALESCE('/'||external_channel,''),id,order_id,NULL,amount_fen::text,'0','0',NULL,'received',received_at::text FROM mixed_manual_payments WHERE store_id=s
   UNION ALL SELECT '支付请求/'||channel||'/'||mode,id,COALESCE(order_id,purchase_id),NULL,amount_fen::text,'0','0',NULL,state,created_at::text FROM payment_attempts WHERE store_id=s
   UNION ALL SELECT '渠道实收/'||channel||'/'||mode,id,attempt_id,NULL,amount_fen::text,'0','0',NULL,'received',paid_at::text FROM payment_fund_records WHERE store_id=s
   UNION ALL SELECT '现金退款/'||kind,id,receipt_id,NULL,amount_fen::text,'0','0',NULL,CASE WHEN cash_returned THEN 'returned' ELSE 'correction' END,booked_at::text FROM cash_refunds WHERE store_id=s
   UNION ALL SELECT '退款申请/'||kind,id,target_id,member_id,amount_fen::text,'0','0',NULL,'requested',created_at::text FROM channel_refund_cases WHERE store_id=s
   UNION ALL SELECT '渠道退款/'||method,id,case_id,NULL,amount_fen::text,'0','0',NULL,state||'/'||application_state,COALESCE(booked_at,submitted_at)::text FROM channel_refund_items WHERE store_id=s
   UNION ALL SELECT '现金退卡',id,lot_id,member_id,amount_fen::text,cancelled_bonus_fen::text,'0',cancelled_uses::text,'returned',booked_at::text FROM card_return_receipts WHERE store_id=s
   UNION ALL SELECT '权益流水/'||kind,id,lot_id,member_id,principal_fen::text,bonus_fen::text,unknown_fen::text,uses_delta::text,'recorded',created_at::text FROM benefit_entries WHERE store_id=s
   UNION ALL SELECT '独立补偿/'||payer||'/'||kind,id,case_id,NULL,amount_fen::text,'0','0',NULL,'actual_delivered',occurred_at::text FROM compensation_records WHERE store_id=s
   ORDER BY kind,id LIMIT 10001
 )r;out:=out||v;
 END IF;
 IF 'financial'=ANY(scopes) THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) INTO v FROM (
   SELECT 'cash_refund_request'::text AS kind,f.id,f.order_id AS source_id,o.member_id,'0'::text AS amount,'0'::text AS bonus,'0'::text AS unknown,NULL::text AS uses,CASE WHEN EXISTS(SELECT 1 FROM cash_refunds r WHERE r.application_id=f.id) THEN 'completed' ELSE 'pending' END AS state,f.requested_at::text AS at,''::text AS details FROM cash_refund_requests f JOIN orders o ON o.id=f.order_id WHERE f.store_id=s
   UNION ALL SELECT 'benefit_refund_request',f.id,f.receipt_id,f.member_id,f.snapshot->>'principalFen',f.snapshot->>'bonusFen',f.snapshot->>'unknownFen',f.snapshot->>'uses',COALESCE(r.outcome,'pending'),f.created_at::text,'' FROM benefit_refund_requests f LEFT JOIN benefit_refund_results r ON r.id=f.id WHERE f.store_id=s
   UNION ALL SELECT 'opening_refund_review',r.id,r.lot_id,r.member_id,'0','0','0',NULL,'requires_actual_refund_verification',r.created_at::text,'' FROM opening_refund_reviews r WHERE r.store_id=s
   UNION ALL SELECT 'operation_case/'||c.kind,c.id,c.source_id,(c.source_snapshot->>'memberId')::uuid,'0','0','0',NULL,c.status,c.created_at::text,'' FROM operation_cases c WHERE c.store_id=s
   UNION ALL SELECT 'software_fee_refund',r.id,r.id,NULL,r.amount_fen::text,'0','0',NULL,CASE WHEN r.amount_fen=0 THEN 'not_required' WHEN EXISTS(SELECT 1 FROM subscription_refund_payments p WHERE p.case_id=r.id) THEN 'completed' ELSE 'pending' END,r.created_at::text,'separate_platform_software_ledger' FROM subscription_refund_cases r WHERE r.store_id=s
   LIMIT 10001
  )r;out:=out||v;
 END IF;
 IF jsonb_array_length(out)>10000 THEN RAISE EXCEPTION 'EXIT_TOO_LARGE' USING ERRCODE='P0029';END IF;
 RETURN out;
END $$;
REVOKE ALL ON FUNCTION salon_exit_export_rows(uuid,uuid,text[],uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_exit_export_rows(uuid,uuid,text[],uuid) TO salon_runtime;

CREATE FUNCTION salon_customer_exit_notice(s uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE uid uuid:=nullif(current_setting('app.user_id',true),'')::uuid;out jsonb;BEGIN
 IF current_setting('app.client',true)<>'customer' OR NOT EXISTS(SELECT 1 FROM users WHERE id=uid AND status='active') OR NOT EXISTS(SELECT 1 FROM customer_store_entries WHERE store_id=s AND user_id=uid) THEN RETURN jsonb_build_object('items','[]'::jsonb);END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'kind',c.kind,'status',c.status,'startDay',c.start_day,'deadlineDay',c.deadline_day,'contact',c.contact,'notice',c.notice,'escalated',EXISTS(SELECT 1 FROM exit_events e WHERE e.case_id=c.id AND kind='escalated'),'ownNoticeResult',(SELECT n.result FROM exit_notices n JOIN member_bindings b ON b.store_id=n.store_id AND b.member_id=n.member_id WHERE n.case_id=c.id AND b.customer_id=uid AND b.revoked_at IS NULL AND NOT EXISTS(SELECT 1 FROM member_identity_holds h WHERE h.store_id=s AND h.member_id=b.member_id AND h.released_at IS NULL) ORDER BY n.created_at DESC LIMIT 1)) ORDER BY c.started_at DESC),'[]'::jsonb) INTO out FROM (SELECT * FROM exit_cases WHERE store_id=s ORDER BY started_at DESC LIMIT 10)c;
 RETURN jsonb_build_object('items',out);
END $$;
REVOKE ALL ON FUNCTION salon_customer_exit_notice(uuid) FROM PUBLIC;GRANT EXECUTE ON FUNCTION salon_customer_exit_notice(uuid) TO salon_runtime;
