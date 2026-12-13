import { supabase } from '@/lib/supabase';
import { dispatchPlatformEmail } from '@/lib/emailDispatchApi';

export interface CreatedDigitalKeyDelivery {
  id: string;
  token: string;
  url: string;
  clientAdminEmail: string;
}

export interface DigitalKeyDeliveryInfo {
  orderNumber: string;
  subOrderId: string;
  itemName: string;
  fileName: string;
  notes?: string | null;
  maskedAdminEmail: string;
  clientAdminEmail: string;
  downloadCount: number;
}

export async function createDigitalKeyDeliveryInSupabase(params: {
  orderNumber: string;
  subOrderId: string;
  poNumber?: string;
  itemName: string;
  notes?: string;
  fileName: string;
  fileMimeType?: string;
  fileDataUrl: string;
}): Promise<CreatedDigitalKeyDelivery> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('create_digital_key_delivery', {
    p_order_number: params.orderNumber,
    p_sub_order_id: params.subOrderId,
    p_po_number: params.poNumber ?? null,
    p_item_name: params.itemName,
    p_notes: params.notes ?? null,
    p_file_name: params.fileName,
    p_file_mime_type: params.fileMimeType || 'application/octet-stream',
    p_file_data_url: params.fileDataUrl,
  });
  if (error || !data) {
    throw new Error(error?.message || 'Unable to save digital key file in backend.');
  }
  const res = data as { id: string; token: string; clientAdminEmail?: string };
  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  return {
    id: res.id,
    token: res.token,
    url: `${origin}/secure-delivery/${encodeURIComponent(res.token)}`,
    clientAdminEmail: res.clientAdminEmail || '',
  };
}

export async function getDigitalKeyDeliveryInfo(token: string): Promise<DigitalKeyDeliveryInfo> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('get_digital_key_delivery_info', {
    p_token: token,
  });
  if (error || !data) {
    throw new Error(error?.message || 'Secure delivery link not found or inaccessible.');
  }
  return data as DigitalKeyDeliveryInfo;
}

export async function requestAndSendDigitalKeyOtp(token: string): Promise<{
  sentTo: string;
  emailSent: boolean;
  emailError?: string;
}> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('request_digital_key_otp', {
    p_token: token,
  });
  if (error || !data) {
    throw new Error(error?.message || 'Unable to generate 6-digit OTP.');
  }
  const payload = data as {
    otp: string;
    clientAdminEmail: string;
    orderNumber: string;
    itemName: string;
    fileName: string;
  };

  const dispatchRes = await dispatchPlatformEmail({
    category: 'procurement_notification',
    to: [payload.clientAdminEmail],
    subject: `Your 6-Digit OTP for Digital License Download — Order ${payload.orderNumber}`,
    htmlBody: `
      <p>Hello,</p>
      <p>A download was requested for your digital license file <strong>${payload.fileName}</strong> (${payload.itemName}) on Order <strong>${payload.orderNumber}</strong>.</p>
      <p>Your 6-digit verification OTP is:</p>
      <div style="font-size:28px;font-weight:700;letter-spacing:6px;padding:12px 18px;background:#f1f5f9;border-radius:8px;display:inline-block;color:#0f172a;">${payload.otp}</div>
      <p>This OTP is valid for 10 minutes. Do not share it with anyone.</p>
    `,
    textBody: `Your 6-digit OTP to download ${payload.fileName} (${payload.itemName}) for Order ${payload.orderNumber} is: ${payload.otp}. Valid for 10 minutes.`,
    referenceType: 'order',
    referenceId: payload.orderNumber,
  });

  return {
    sentTo: payload.clientAdminEmail,
    emailSent: dispatchRes.sent,
    emailError: dispatchRes.error,
  };
}

export async function verifyDigitalKeyOtpAndDownload(token: string, otp: string): Promise<{
  fileName: string;
  fileMimeType: string;
  fileDataUrl: string;
}> {
  if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
    throw new Error('Supabase client is not initialized.');
  }
  const { data, error } = await supabase.rpc('verify_digital_key_otp', {
    p_token: token,
    p_otp: otp,
  });
  if (error || !data) {
    throw new Error(error?.message || 'Invalid or expired OTP.');
  }
  return data as {
    fileName: string;
    fileMimeType: string;
    fileDataUrl: string;
  };
}
