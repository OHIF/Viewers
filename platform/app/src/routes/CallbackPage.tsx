import React, { useState } from 'react';
import { useOidcCallback } from '../hooks/useOidcCallback';

function CallbackPage({ userManager, onRedirectSuccess }) {
  const [failed, setFailed] = useState(false);
  useOidcCallback(userManager, 'signinRedirectCallback', onRedirectSuccess, () => setFailed(true));
  // A provider error can contain details of the request. Keep them off the page.
  return failed ? <p role="alert">Sign-in failed. Open the viewer again to retry.</p> : null;
}

export default CallbackPage;
