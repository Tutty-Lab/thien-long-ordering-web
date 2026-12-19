$ErrorActionPreference='Stop'
$env:POSTGRES_PASSWORD=[guid]::NewGuid().ToString('N')
$id=docker run -d --rm -e POSTGRES_PASSWORD -e POSTGRES_DB=tl_fulfillment_test -p 127.0.0.1::5432 postgres:17-alpine
if($LASTEXITCODE -ne 0){throw 'PostgreSQL start failed'}
try{
 $port=(docker port $id 5432/tcp).Split(':')[-1]
 $env:DATABASE_URL="postgresql://postgres:$($env:POSTGRES_PASSWORD)@127.0.0.1:$port/tl_fulfillment_test"
 $env:DATABASE_URL_UNPOOLED=$env:DATABASE_URL
 for($n=0;$n -lt 35;$n++){
   docker exec $id pg_isready -h 127.0.0.1 -U postgres | Out-Null
   if($LASTEXITCODE -eq 0){break}
   Start-Sleep -Seconds 1
 }
 node scripts/vercel-build.mjs
 if($LASTEXITCODE -ne 0){throw 'PostgreSQL migration failed'}
 docker exec $id psql -d tl_fulfillment_test -U postgres -c "INSERT INTO menu_items(id,name,category,price_cents) VALUES('1','Test','Test',1100)"
 node scripts/vercel-build.mjs
 if($LASTEXITCODE -ne 0){throw 'Repeat migration failed'}
 node --import tsx scripts/check-fulfillment.ts
 if($LASTEXITCODE -ne 0){throw 'Order integration failed'}
}finally{
 docker stop $id | Out-Null
}
