$ErrorActionPreference='Stop'
$env:MYSQL_ROOT_PASSWORD=[guid]::NewGuid().ToString('N')
$id=docker run -d --rm -e MYSQL_ROOT_PASSWORD -e MYSQL_DATABASE=tl_fulfillment_test -p 127.0.0.1::3306 mysql:8.4
if($LASTEXITCODE -ne 0){throw 'MySQL start failed'}
try{
 $port=(docker port $id 3306/tcp).Split(':')[-1]
 $env:DATABASE_URL="mysql://root:$($env:MYSQL_ROOT_PASSWORD)@127.0.0.1:$port/tl_fulfillment_test"
 for($n=0;$n -lt 75;$n++){
   docker exec $id mysqladmin ping -h 127.0.0.1 --silent 2>$null | Out-Null
   if($LASTEXITCODE -eq 0){break}
   Start-Sleep -Seconds 1
 }
 node --import tsx scripts/migrate.ts
 if($LASTEXITCODE -ne 0){throw 'MySQL migration failed'}
 node --import tsx scripts/migrate.ts
 if($LASTEXITCODE -ne 0){throw 'Repeat MySQL migration failed'}
 node --import tsx scripts/check-fulfillment.ts
 if($LASTEXITCODE -ne 0){throw 'Order integration failed'}
 node --import tsx scripts/check-buildout.ts
 if($LASTEXITCODE -ne 0){throw 'Admin buildout integration failed'}
}finally{
 docker stop $id | Out-Null
}
