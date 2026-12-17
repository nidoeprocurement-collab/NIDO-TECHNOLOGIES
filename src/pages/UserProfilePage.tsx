import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import {
  fetchMyClientProfile,
  type ClientProfileRecord,
} from '@/lib/clientProfileApi';
import { Building2, AlertCircle, Loader2, Shield, User } from 'lucide-react';

export default function UserProfilePage() {
  const { user } = useAuth();
  const [profile, setProfile] = useState<ClientProfileRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErrorMsg(null);
    fetchMyClientProfile()
      .then((data) => {
        if (!active) return;
        setProfile(data);
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load profile details');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-gray-500">
        <Loader2 className="h-6 w-6 animate-spin mr-2 text-blue-600" />
        Loading profile...
      </div>
    );
  }

  const formatStatus = (raw?: string | null) => {
    const val = String(raw || 'active').trim();
    return val ? val.charAt(0).toUpperCase() + val.slice(1) : 'Active';
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-3xl font-bold text-gray-900 dark:text-white">My Profile</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
          View your organisation and personal account details.
        </p>
      </div>

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={16} className="shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Read-only Organisation & Account Context */}
      <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-6">
        <div className="flex items-center gap-2 mb-4">
          <Building2 size={18} className="text-blue-600" />
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Organisation &amp; Access
          </h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          {[
            { label: 'Organisation', value: profile?.organization_name || user?.clientName || '—' },
            { label: 'Client Code', value: profile?.client_code || user?.clientCode || '—' },
            { label: 'Email (Read-Only)', value: profile?.email || user?.email || '—' },
            { label: 'Portal Role', value: profile?.role_name || user?.role || '—' },
            { label: 'Employee ID', value: profile?.client_employee_code || '—' },
            { label: 'Account Status', value: formatStatus(profile?.status) },
          ].map(({ label, value }) => (
            <div key={label}>
              <p className="text-gray-500 dark:text-gray-400 text-xs uppercase tracking-wider mb-1">
                {label}
              </p>
              <p className="text-gray-900 dark:text-white font-medium">{value}</p>
            </div>
          ))}
        </div>
        <div className="mt-4 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
          <Shield size={14} className="shrink-0" />
          <span>Organisation, role, email, and status are managed by your Client Administrator.</span>
        </div>
      </div>

      {/* Read-only Personal Details */}
      <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-6">
        <div className="flex items-center gap-2 mb-4">
          <User size={18} className="text-blue-600" />
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Personal Details
          </h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          {[
            { label: 'Full Name', value: profile?.name || user?.name || '—' },
            { label: 'Email ID', value: profile?.email || user?.email || '—' },
            { label: 'Phone Number', value: profile?.phone || '—' },
            { label: 'Job Title', value: profile?.designation || '—' },
            { label: 'Department', value: profile?.department || user?.department || '—' },
            { label: 'Reporting Manager', value: profile?.reporting_manager || '—' },
            { label: 'Gender', value: profile?.gender || '—' },
            { label: 'Role', value: profile?.role_name || user?.role || '—' },
            { label: 'Status', value: formatStatus(profile?.status) },
            { label: 'Joining Date', value: profile?.joining_date || '—' },
          ].map(({ label, value }) => (
            <div key={label}>
              <p className="text-gray-500 dark:text-gray-400 text-xs uppercase tracking-wider mb-1">
                {label}
              </p>
              <p className="text-gray-900 dark:text-white font-medium">{value}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
