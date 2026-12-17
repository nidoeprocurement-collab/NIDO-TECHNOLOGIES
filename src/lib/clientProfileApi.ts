import { supabase } from '@/lib/supabase';

export interface ClientProfileRecord {
  id: string;
  auth_user_id: string;
  name: string;
  email: string;
  phone: string | null;
  designation: string | null;
  department: string | null;
  client_employee_code: string | null;
  reporting_manager?: string | null;
  gender?: string | null;
  joining_date?: string | null;
  status: string;
  user_type: string;
  last_login_at: string | null;
  client_id: string;
  organization_name: string;
  client_code: string;
  role_name: string | null;
}

export async function fetchMyClientProfile(): Promise<ClientProfileRecord> {
  const { data, error } = await supabase.rpc('get_my_client_profile');
  if (error) {
    throw new Error(error.message || 'Unable to load client profile');
  }
  const profile = data as ClientProfileRecord;
  try {
    const { data: userRow } = await supabase
      .from('client_users')
      .select('client_employee_code, designation, metadata')
      .eq('id', profile.id)
      .maybeSingle();
    const row = userRow as {
      client_employee_code?: string | null;
      designation?: string | null;
      metadata?: Record<string, unknown> | null;
    } | null;
    const meta = (row?.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>;
    return {
      ...profile,
      client_employee_code:
        profile.client_employee_code ||
        row?.client_employee_code ||
        (typeof meta.employeeId === 'string' && meta.employeeId.trim() ? meta.employeeId.trim() : null),
      designation:
        profile.designation ||
        row?.designation ||
        (typeof meta.jobTitle === 'string' && meta.jobTitle.trim() ? meta.jobTitle.trim() : null),
      reporting_manager:
        typeof meta.reportingManager === 'string' && meta.reportingManager.trim()
          ? meta.reportingManager.trim()
          : null,
      gender:
        typeof meta.gender === 'string' && meta.gender.trim()
          ? meta.gender.trim()
          : null,
      joining_date:
        typeof meta.joiningDate === 'string' && meta.joiningDate.trim()
          ? meta.joiningDate.trim()
          : typeof meta.joining_date === 'string' && meta.joining_date.trim()
            ? meta.joining_date.trim()
            : null,
    };
  } catch {
    return profile;
  }
}

export async function updateMyClientProfile(input: {
  name: string;
  phone?: string | null;
  designation?: string | null;
  department?: string | null;
}): Promise<ClientProfileRecord> {
  const { data, error } = await supabase.rpc('update_my_client_profile', {
    p_name: input.name,
    p_phone: input.phone ?? null,
    p_designation: input.designation ?? null,
    p_department: input.department ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to update client profile');
  }
  return data as ClientProfileRecord;
}

