/** 사설망·루프백 주소. 공개 페이지가 이런 주소의 CSS 를 링크해 우리를 통해 내부망을 읽지 못하게 막는다 */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === '0.0.0.0' ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^\[(::1|f[cd]|fe80)/.test(h)
  );
}
