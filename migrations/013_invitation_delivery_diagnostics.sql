alter table quack.invitations drop constraint invitations_delivery_error_check;
alter table quack.invitations add constraint invitations_delivery_error_check
  check (delivery_error in ('rate_limited','quota_exceeded','unavailable','sender_rejected',
    'credentials_rejected','request_rejected','transport_error','provider_response'));
