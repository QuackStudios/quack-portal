export type AuditEmailKind='acknowledgement'|'report';

export const auditEmailContent={
  acknowledgement:{
    subject:'We received your website audit request',
    title:'Your audit request is in.',
    intro:(business:string)=>`Thank you for requesting a website audit${business}. We’ve received your request and will start reviewing your site.`,
    detail:'Our team will review the findings before we email your personalised interactive report.'
  },
  report:{
    subject:'Your Quack Studios website audit is ready',
    title:'Your website audit is ready.',
    intro:(business:string)=>`We’ve finished reviewing the website audit${business}.`,
    detail:'Your interactive report walks through the findings and the changes we’d prioritise first.'
  }
} satisfies Record<AuditEmailKind,{subject:string;title:string;intro:(business:string)=>string;detail:string}>;
