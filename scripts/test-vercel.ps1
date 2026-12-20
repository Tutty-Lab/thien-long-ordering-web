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
 $env:VERCEL_ENV='test'
 function Invoke-TestSql([string]$query) {
   $value=docker exec $id psql -At -v ON_ERROR_STOP=1 -d tl_fulfillment_test -U postgres -c $query
   if($LASTEXITCODE -ne 0){throw 'Test SQL failed'}
   return $value
 }
 Invoke-TestSql (Get-Content db/001_neon.sql -Raw)
 Invoke-TestSql "INSERT INTO menu_items(id,name,category,price_cents) VALUES('1','Existing','Món chính',1100)"
 node scripts/migrate-neon.mjs
 if($LASTEXITCODE -ne 0){throw 'PostgreSQL migration failed'}
 if((Invoke-TestSql "SELECT count(*) FROM menu_items") -ne '261'){throw 'Incorrect catalog size'}
 if((Invoke-TestSql "SELECT count(*) FROM menu_categories") -ne '36'){throw 'Incorrect category count'}
 if((Invoke-TestSql "SELECT name FROM menu_items WHERE id='1'") -ne 'Existing'){throw 'Existing row overwritten'}
 Invoke-TestSql "DELETE FROM menu_items WHERE id='2'; UPDATE menu_items SET price_cents=2101 WHERE id='3'"
 node scripts/migrate-neon.mjs
 if($LASTEXITCODE -ne 0){throw 'Repeat migration failed'}
 if((Invoke-TestSql "SELECT count(*) FROM menu_items WHERE id='2' OR (id='3' AND price_cents<>2101)") -ne '0'){throw 'Admin edits lost'}
 node --import tsx scripts/check-fulfillment.ts
 if($LASTEXITCODE -ne 0){throw 'Order integration failed'}
 node --import tsx scripts/check-buildout.ts
 if($LASTEXITCODE -ne 0){throw 'Admin buildout integration failed'}
}finally{
 docker stop $id | Out-Null
}
