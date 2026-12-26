/** One reader for a published meeting plan, shared by navigation and legacy URLs. */
export const reportLink = (id: string) => '/documents?' + new URLSearchParams({ meeting: id });
