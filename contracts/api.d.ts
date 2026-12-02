import type { BusinessType, DateRange, LeadStatus, Qualification, QualificationProfile, RequestStatus } from './portal.js';

export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'viewer';
export type AgencyRole = 'agency_admin' | 'agency_staff';
export type GoogleProvider = 'ga4' | 'gsc';

export interface Account {
  user: { id: string; email: string };
  agency?: AgencyRole;
  theme: 'light' | 'dark';
  organisations: Array<{
    id: string; name: string; kind: BusinessType; timezone: string; currency: string;
    role: WorkspaceRole | null;
  }>;
}
export interface Enquiry {
  id: string; websiteId: string; date: string; submittedAt: string;
  name: string; email: string | null; phone: string | null; company: string | null; subject: string | null;
  message: string; page: string | null; referrer: string | null; service: string;
  source: string; utm: { source?: string; medium?: string; campaign?: string };
  status: LeadStatus; override: Qualification | null;
  assignedUser: string | null; saleValue: number | null; saleCurrency: string | null;
  outcomeDate: string | null; outcomeEvidence: string | null;
  detail: boolean; spam: boolean; notes: string[];
}
export interface EnquiryPage { items: Enquiry[]; nextOffset: number | null }
export interface EnquiryReport {
  range: DateRange; timezone: string; source: 'portal_enquiries'; provenance: 'observed';
  refreshedAt: string; available: boolean;
  points: Array<{ date: string; enquiries: number; qualified: number }>;
}
export interface WorkspaceData {
  profile: QualificationProfile; interpretationEnabled: boolean;
  websites: Array<{ id: string; domain: string; enabled: boolean; lastTestAt: string | null }>;
  requests: Array<{
    id: string; type: string; subject: string; details: string; status: RequestStatus;
    createdAt: string; serviceId: string | null; replies: string[];
  }>;
  projects: Array<{
    id: string; name: string; status: 'Planned' | 'In progress' | 'Complete'; description: string;
    milestones: Array<{ name: string; complete: boolean }>; updatedAt: string;
  }>;
  services: Array<{ id: string; name: string; description: string; status: 'Active' | 'Paused' | null }>;
  connections: Array<{
    provider: GoogleProvider; status: 'disconnected' | 'select_property' | 'connected' | 'error';
    errorCode: string | null; lastSyncedAt: string | null; agencyManaged: boolean; propertyId: string | null;
    lastAttemptAt: string | null; nextSyncAt: string | null; dataThrough: string | null;
    finalised: boolean; realtimeEnabled: boolean;
  }>;
  feedback: Array<{ insight: 'backlog' | 'source'; periodEnd: string; state: 'reviewed' | 'dismissed' }>;
  history: Array<{ action: string; target: string | null; at: string }>;
}
export interface GoogleRealtimeReading {
  status: 'live' | 'stale' | 'pending' | 'unavailable';
  activeUsers: number | null; fetchedAt: string | null; errorCode: string | null;
}
