import { useEffect, useRef, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { ArrowLeft, CheckCircle2, Download, KeyRound, Lock, Mail, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import {
  getDigitalKeyDeliveryInfo,
  requestAndSendDigitalKeyOtp,
  verifyDigitalKeyOtpAndDownload,
  type DigitalKeyDeliveryInfo,
} from "@/lib/digitalKeyDeliveryApi";

export default function SecureDeliveryPage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState<DigitalKeyDeliveryInfo | null>(null);
  const [loadError, setLoadError] = useState("");
  const [otpSending, setOtpSending] = useState(false);
  const [otpSentTo, setOtpSentTo] = useState("");
  const [otp, setOtp] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState("");
  const [downloaded, setDownloaded] = useState(false);
  const autoRequestedRef = useRef(false);

  const sendOtp = async () => {
    if (!token || otpSending) return;
    setOtpSending(true);
    setVerifyError("");
    try {
      const res = await requestAndSendDigitalKeyOtp(token);
      setOtpSentTo(res.sentTo);
      if (res.emailSent) {
        toast.success(`6-digit OTP sent to Client Admin (${res.sentTo}).`);
      } else {
        toast.error(res.emailError || `OTP generated, but email dispatch to ${res.sentTo} failed.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to send OTP.";
      setVerifyError(msg);
      toast.error(msg);
    } finally {
      setOtpSending(false);
    }
  };

  useEffect(() => {
    if (!token) {
      setLoadError("Invalid secure delivery link.");
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void getDigitalKeyDeliveryInfo(token)
      .then((data) => {
        if (!active) return;
        setInfo(data);
        setLoading(false);
        if (!autoRequestedRef.current) {
          autoRequestedRef.current = true;
          void sendOtp();
        }
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : "Unable to load secure delivery link.");
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleVerifyAndDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || verifying) return;
    const cleaned = otp.replace(/\D/g, "");
    if (cleaned.length !== 6) {
      setVerifyError("Enter the 6-digit OTP sent to the Client Admin email.");
      return;
    }
    setVerifying(true);
    setVerifyError("");
    try {
      const file = await verifyDigitalKeyOtpAndDownload(token, cleaned);
      const a = document.createElement("a");
      a.href = file.fileDataUrl;
      a.download = file.fileName || "license-key";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setDownloaded(true);
      toast.success(`Verified! Downloading ${file.fileName}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid or expired OTP.";
      setVerifyError(msg);
      toast.error(msg);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10">
      <div className="mx-auto max-w-lg">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" /> Back
        </button>

        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 bg-slate-900 px-6 py-5 text-white">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/20 text-sky-300">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-semibold">Secure License Key Download</h1>
                <p className="text-xs text-slate-300">One-time download link · 6-digit OTP verification required</p>
              </div>
            </div>
          </div>

          <div className="p-6">
            {loading ? (
              <div className="py-8 text-center text-sm text-slate-500">Loading delivery details…</div>
            ) : loadError ? (
              <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">{loadError}</div>
            ) : info ? (
              <div className="space-y-5">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs space-y-1.5">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Order</span>
                    <span className="font-semibold text-slate-900">{info.orderNumber}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Product</span>
                    <span className="font-semibold text-slate-900">{info.itemName}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Key File</span>
                    <span className="font-semibold text-slate-900">{info.fileName}</span>
                  </div>
                  {info.notes && (
                    <div className="border-t border-slate-200 pt-2 text-slate-600">
                      <span className="font-medium text-slate-700">Key / Mail Details: </span>
                      {info.notes}
                    </div>
                  )}
                </div>

                <div className="flex items-start gap-2.5 rounded-lg border border-blue-200 bg-blue-50 p-3.5 text-xs text-blue-900">
                  <Mail className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
                  <div className="flex-1">
                    {otpSending ? (
                      <span>Sending 6-digit OTP to Client Admin ({info.maskedAdminEmail})…</span>
                    ) : otpSentTo ? (
                      <span>A 6-digit OTP has been sent to Client Admin <strong>{otpSentTo}</strong>.</span>
                    ) : (
                      <span>Click Resend OTP to send a 6-digit code to Client Admin ({info.maskedAdminEmail}).</span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={otpSending}
                    onClick={() => void sendOtp()}
                    className="inline-flex items-center gap-1 rounded-md border border-blue-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${otpSending ? "animate-spin" : ""}`} /> Resend OTP
                  </button>
                </div>

                <form onSubmit={handleVerifyAndDownload} className="space-y-4">
                  <div>
                    <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                      <KeyRound className="h-3.5 w-3.5" /> Enter 6-Digit OTP *
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={otp}
                      onChange={(e) => {
                        setOtp(e.target.value.replace(/\D/g, "").slice(0, 6));
                        setVerifyError("");
                      }}
                      placeholder="••••••"
                      className="w-full rounded-lg border border-slate-300 px-4 py-2.5 text-center font-mono text-xl font-bold tracking-[0.4em] text-slate-900 focus:border-blue-500 focus:outline-none"
                    />
                  </div>

                  {verifyError && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                      {verifyError}
                    </div>
                  )}

                  {downloaded && (
                    <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs font-medium text-emerald-800">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      OTP verified and file download started. This one-time link is now expired.
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={verifying || downloaded || otp.length !== 6}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
                  >
                    {verifying ? (
                      <>
                        <Lock className="h-4 w-4" /> Verifying OTP…
                      </>
                    ) : (
                      <>
                        <Download className="h-4 w-4" /> Verify OTP &amp; Download File
                      </>
                    )}
                  </button>
                </form>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
