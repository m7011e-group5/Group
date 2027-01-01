const Pool = require("pg").Pool;

const pool = new Pool({
    host:'postgres-service.db.svc.cluster.local',            
    user:'postgres' ,               
    password:'Password',   
    database:'groups_db',
    port: 5432   
                
});




module.exports = pool;