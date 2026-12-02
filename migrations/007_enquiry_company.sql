alter table quack.enquiries add column company text
  check (company is null or char_length(company) between 1 and 150);
