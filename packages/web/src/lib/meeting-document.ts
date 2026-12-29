/** One reader for a published meeting plan, shared by navigation and legacy URLs. */
export const reportLink = (id: string, from?: 'review') => '/documents?' + new URLSearchParams(from ? { meeting: id, from } : { meeting: id });
