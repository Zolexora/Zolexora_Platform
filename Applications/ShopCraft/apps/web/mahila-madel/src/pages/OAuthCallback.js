import { useNavigate } from 'react-router-dom';
import { OAuthCallback } from '@zolexora/shop-sign-in';

export default function OAuthCallbackPage() {
  const navigate = useNavigate();
  return (
    <div style={{ padding: '40px 16px' }}>
      <OAuthCallback
        brand="Mahila Madel"
        accent="#B5445A"
        authPath="/auth"
        homePath="/"
        onSignedIn={() => navigate('/', { replace: true })}
      />
    </div>
  );
}
