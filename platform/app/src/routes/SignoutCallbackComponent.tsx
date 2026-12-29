import { useOidcCallback } from '../hooks/useOidcCallback';
import { readViewerRedirect } from '../utils/sanitizeRedirect';
import { useLocation, useNavigate } from 'react-router-dom';

/**
 * Finishes a sign-out at the post-logout page, then returns to the page in
 * `ohif-redirect-to`. The OIDC routes store the page they are on, usually this
 * one, so it stays put then rather than add a history entry for it.
 */
function SignoutCallbackComponent({ userManager }) {
  const navigate = useNavigate();
  const location = useLocation();

  useOidcCallback(
    userManager,
    'signoutRedirectCallback',
    () => {
      const stored = readViewerRedirect();
      if (!stored) {
        return;
      }
      const { pathname, search = '' } = stored;
      if (pathname === location.pathname && search === location.search) {
        return;
      }

      navigate({ pathname, search }, { replace: true });
    },
    () => {
      // The configured sign-out destination may also be the public landing page.
      if (new URLSearchParams(location.search).has('state')) {
        console.warn('Could not complete sign-out.');
      }
    }
  );

  return null;
}

export default SignoutCallbackComponent;
