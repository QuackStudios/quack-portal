export type ReportingDate = string;
export type BusinessType = 'trade' | 'venue' | 'shop';
export type LeadStatus = 'New' | 'Reviewed' | 'Contacted' | 'Qualified' | 'Won' | 'Lost' | 'Spam';
export type Qualification = 'High Potential' | 'Medium Potential' | 'Needs Information' | 'Likely Spam';
export type RequestStatus = 'Submitted' | 'In progress' | 'Resolved';
export type Capability = 'traffic' | 'enquiries' | 'bookings' | 'orders' | 'requests';

export interface DateRange { start: ReportingDate; end: ReportingDate }
export interface Organisation {
  id: string; name: string; kind: BusinessType; domain: string; initials: string; plan: string;
  empty?: boolean; outcome?: 'Bookings' | 'Orders'; services: string[]; paths: string[];
}
export interface TrafficDay {
  date: ReportingDate; sessions: number; channels: number[]; paths: number[]; devices: number[];
}
export interface Lead {
  id: string; date: ReportingDate; name: string; email: string; phone: string;
  service: string; source: string; page: string; message: string;
  detail: boolean; spam: boolean; status: LeadStatus; override?: Qualification | '';
  saleValue?: number | null; notes: string[];
}
export interface QualificationProfile { required: string; reviewThreshold: number; minSource: number }
export interface QualificationResult { grade: Qualification; reason: string; next: string }
export interface Outcome {id: string; date: ReportingDate; label: string; amount: number; leadId?: string}
export interface Project {id: string; title: string; stage: string; progress: number; milestones: string[]; done: number}
export interface Snapshot {
  hasForms: boolean; traffic: TrafficDay[]; leads: Lead[]; outcomes: Outcome[]; projects: Project[];
  activity: Array<{date: ReportingDate; title: string; detail: string}>;
}
export interface SupportRequest {
  id: string; type: string; subject: string; details: string; attachment: string;
  status: RequestStatus; replies: string[]; createdAt: string;
}
export type LeadUpdate = Pick<Lead, 'status' | 'override' | 'saleValue' | 'notes'>;
export interface PortalDataReader {
  organisations(): Promise<Organisation[]>;
  snapshot(orgId: string, range: DateRange): Promise<Snapshot>;
  profile(orgId: string): Promise<QualificationProfile>;
  requests(orgId: string): Promise<SupportRequest[]>;
}
export interface PortalDataWriter {
  saveLead(orgId: string, leadId: string, patch: LeadUpdate): Promise<Lead>;
  saveProfile(orgId: string, profile: QualificationProfile): Promise<QualificationProfile>;
  createRequest(orgId: string, payload: Pick<SupportRequest,'type' | 'subject' | 'details' | 'attachment'>): Promise<SupportRequest>;
}
export interface QualificationProvider {
  evaluate(lead: Pick<Lead,'message'|'service'|'detail'|'spam'>, profile: QualificationProfile): Promise<QualificationResult>;
}
