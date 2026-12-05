#!/bin/zsh
# One-time helper: sign in to Google and print a refresh token for Netlify.
# Needs only zsh and curl (built into macOS). Run: zsh scripts/get-google-refresh-token.sh
read "CID?Paste Client ID: "
read -s "CSEC?Paste Client Secret (it won't show as you paste): "; echo
R="http://127.0.0.1:53682"
SCOPE="https://www.googleapis.com/auth/calendar.events%20https://www.googleapis.com/auth/calendar.readonly%20https://www.googleapis.com/auth/contacts"
open "https://accounts.google.com/o/oauth2/v2/auth?client_id=$CID&redirect_uri=$R&response_type=code&access_type=offline&prompt=consent&scope=$SCOPE"
echo "Click Allow in the browser. The next page says it can't connect. That's expected."
CODE=""
while [[ -z "$CODE" ]]; do
  read "URL?Copy the full address from the browser and paste it here: "
  [[ "$URL" == *code=* ]] && CODE=$(echo "$URL" | sed -E 's/.*[?&]code=([^&]+).*/\1/; s/%2F/\//g')
done
echo; curl -s https://oauth2.googleapis.com/token -d client_id="$CID" -d client_secret="$CSEC" --data-urlencode code="$CODE" -d redirect_uri="$R" -d grant_type=authorization_code | grep -E '"(refresh_token|scope|error|error_description)"'
